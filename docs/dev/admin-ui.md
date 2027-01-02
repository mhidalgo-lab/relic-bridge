# Admin UI: conventions for screens

The admin panel is server-rendered HTML under `/admin` (P4-03, ADR-0004). It lives in `packages/admin-ui` (web-standard,
depends on Hono only) and is mounted by `createHttpApp` whenever sign-in is configured, so `relic-bridge serve` and the
Worker serve the same pages. This page is for people adding screens (P4-04 and later).

## Layout of the package

| File | What it holds |
|---|---|
| `src/app.ts` | `createAdminUi(deps)`: the `/admin` sub-app. `registerScreens` lists every screen; the catch-all comes last. |
| `src/kit.ts` | `kit.page`, `kit.form`, `kit.callAdmin`, `kit.redirect`, `adminPath`, `pageFetchProblem`. |
| `src/components.tsx` | `Layout`, `Nav` (`NAV_ITEMS`), `Flash`, `Form`, `QueryForm`, `TextField`, `SelectField`, `Checkbox`, `Button`, `LinkButton`, `ConfirmAction` (`CONFIRM_FIELD`), `SecretOnce`, `DataTable`, `Pager`, `Badge`, `Facts`, `Time`, `localHref`. |
| `src/pages.tsx` | `htmlResponse`, `renderDocument`, `LoginPage`, `MessagePage`, `errorPage`. |
| `src/snippets.ts`, `src/snippets.tsx` | `clientSnippets` / `endpointFor` (pure text of the client configuration snippets, endpoint from `RB_PUBLIC_URL`) and `SnippetList` (the shared Connect and one-time token list). |
| `src/flash.ts` | The flash catalogue (`FLASH_MESSAGES`, `FlashCode`). |
| `src/headers.ts` | `UI_CSP`, `PERMISSIONS_POLICY`, `UI_PAGE_HEADERS`. |
| `src/screens/*.tsx` | One file per screen, exporting `register<Screen>(ui, kit)`. `overview.tsx` is the smallest; `tokens.tsx` shows lists, two-step forms, confirmations and the one-time secret page. |
| `src/screens/data.ts` | Parsers for admin API rows (users, keys, projects, grants, tokens) and lists, `isId`, `validCursor`. |
| `src/screens/shared.tsx` | Screen helpers: `listOne` / `listAll`, `problemOf`, `loadFailed`, `flashFor`, `formMessage`, `confirmed` / `confirmPage` / `RowAction`, `ToolChecklist` / `toolsFrom`, `AccountChecklist` / `accountsFrom`, `LimitsFields` / `limitsFrom`, `Notes`, `When`, `withQuery`. |
| `assets/admin.css`, `assets/admin.js` | The only stylesheet and script. Compiled into `src/assets.generated.ts`. |

What the UI needs from the server comes through `AdminUiDeps` (sessions, the in-process admin API call, audit hooks,
and for the screens the tool catalogue `tools`, `publicUrl` and the clock `now`).
`@relic-bridge/http-app` builds it from the P4-02 session manager (`adminUiDeps` in `app.ts`); `admin-ui` never imports
`http-app`.

## Writing a screen

1. Create `src/screens/<name>.tsx` with `/** @jsxImportSource hono/jsx */` under the SPDX line, and export
   `register<Name>(ui: Hono, kit: UiKit)`.
2. Pages: `ui.get('/things', kit.page('admin', async (c, page) => page.html(<Layout …>…</Layout>)))`. Route paths
   are relative to the `/admin` mount (`/things`); links and form actions are absolute (`/admin/things`). Keep both
   as constants (`ROUTE`, `BASE`) like the P4-04 screens do.
   - `kit.page(minRole, …)` checks fetch metadata, runs the per-IP hook, loads the session (no session: `303` to
     `/auth/login?next=<path>`), checks the role (`403` page, audited) and gives you `page.principal`, `page.flash` and
     `page.html(node, status?)`, which also clears a shown flash.
   - Pass `viewer={page.principal}`, `current="/admin/things"` and `flash={page.flash}` to `Layout`.
3. Forms: build them with `<Form action="/admin/things" csrf={principal.csrf}>`. It posts urlencoded with the CSRF
   field. Handle them with `ui.post('/things', kit.form('admin', async (c, principal, form) => …))`. Before your
   handler runs, the kit checks `Origin` / `Sec-Fetch-Site`, the content type, the size (16 KiB) and the `_csrf` token,
   then the role. Read values from `form.fields` (a `URLSearchParams`; `_csrf` already removed).
4. Data and changes: call the admin API in-process, never storage directly:
   ```ts
   const res = await kit.callAdmin(c, principal, { method: 'GET', path: '/tokens', query: { limit: '50' } });
   const done = await kit.callAdmin(c, principal, { method: 'POST', path: adminPath`/tokens/${id}/revoke` }, form);
   ```
   The admin API runs as the signed-in user, with the same validation, role checks, audit rows and error codes as
   for API clients. GET needs no form. POST, PATCH and DELETE throw unless you pass the `VerifiedForm` of the same
   request, so a handler can't skip the CSRF check. Build paths with `adminPath` so every id is one encoded segment.
   The result is `{ status, body }`; errors are `{ error: { code, message } }` (see `docs/reference/admin-api.md`).
   One refusal never reaches your handler: a sensitive change refused for an old sign-in (`403`,
   `detail: reauth_required`, P8-73) makes `kit.callAdmin` throw `ReauthRequiredError`, and `kit.form` answers with a
   `303` to `/auth/login?next=<the Referer page>&reauth=1`. Don't catch it.
5. After a change, Post/Redirect/Get: `return kit.redirect('/admin/things', 'saved')`. Flash codes come from the
   catalogue in `flash.ts`. Add new codes there (the cookie carries the code, never text). For validation errors,
   render the form again with `error=` on the fields and status `422`.
6. Destructive actions (revoke, delete, disable, replacing a key) must check `confirmed(form)` (`confirm=yes`). On the
   detail page use `ConfirmAction` (it sends the field); in list rows use `RowAction`, whose post comes back without
   it, and answer with `confirmPage(…)`. Nothing may change before the confirmation.
7. Lists: `listOne(kit, c, principal, path, parse, query)` for a table page (50 rows, `Pager` with the next cursor),
   `listAll` for pickers and lookups (≤ 1000 rows). Pass only `validCursor(c.req.query('cursor'))`.
8. Navigation: add an entry to `NAV_ITEMS` (`href`, `label`, `minRole`).
9. Register the screen in `registerScreens` (`app.ts`), and add each route to the P2-12 matrix
   (`packages/http-app/test/authz/matrix.ts`, `UI_ROUTES`). The guard test fails until you do.

## Owner-only two-step pages (P4-14)

`users.tsx` shows a dedicated confirmation page for the account unbind: `kit.page('owner')` for `GET /users/:id/unbind` and
`kit.form('owner')` for the POST. The page form carries `confirm=yes` and a field the user must retype (the email); a
wrong value re-renders the form with a fixed message (never the typed value). Gate the entry link by role in the detail
page too, but treat the API as the decision.

## Member screens (P4-15)

`screens/me.tsx` (`/admin/me/*`, minimum role `member`) is the browser side of the `/me/*` API. It never calls the
admin lists (`/credentials`, `/grants`, `/tokens`): every read and write goes to `/me/...`, which looks rows up as the
session user. The pages add one more guard: an id from the URL or a form is looked up in the caller's own `/me` list
first, and a miss is `errorPage(404)` (also for POSTs), so a forged id is never forwarded as a write. There is no
read-by-id in `/me`, so a key page is built from the `/me/credentials` list. The one-time token page is the shared
`IssuedTokenPage` of `tokens.tsx`, and the token form carries the single-use `_once` handle like the admin one. Tests:
`test/me.test.ts` (scripted `/me` API: `test/me-fixture.ts`) and, on the whole app with storage,
`packages/http-app/test/authz/ui-member.test.ts` (the BYO flow through the forms, strict IDOR, caps).

## Audit and usage screens (P4-05)

`screens/audit.tsx` (`/admin/audit`, `/admin/audit.csv`, any role) and `screens/usage.tsx` (`/admin/usage`, admin).
Patterns worth reusing: query-string filters are validated into an `AuditFilter` (anything unknown is dropped, never
forwarded or echoed into a link), ids are resolved to labels with `loadNames` (only for admins: a member cannot read the
lists, and the admin API, not the page, limits a member to their own rows), bars are `<meter>` elements (no inline
style), and a file download is a `kit.page` handler returning its own `Response` with `UI_PAGE_HEADERS`, `no-store`,
`nosniff` and a `Content-Disposition`. Text going into CSV passes `csvCell`.

Since P7-12 the usage screen also shows `GET /usage/quotas` (the quota usage of up to 50 grants: `QuotaTable`, one
`<meter>` per capped measure with `low`/`high` at the warning threshold) and a 14-day series from a second `/audit/stats`
call grouped by `day` (`DailySeries`). Both are extra bounded reads; if one fails its section is left out and the rest of
the page renders. The grant page has the quota form (`POST /admin/grants/:id/quota` calls `PUT /grants/{id}/quota`; blank
fields remove the quota; errors name fields and never echo input); `AdminCall.method` therefore includes `PUT`.

## Connect page (P4-06)

`screens/connect.tsx` (`/admin/connect`, admin) renders `SnippetList` (`snippets.tsx`) from the pure `clientSnippets`
in `snippets.ts`, which the one-time token page in `tokens.tsx` reuses with the new token. To support another client,
add an entry there and a row to the format test in `test/connect.test.ts`. Rules: the endpoint comes from
`deps.publicUrl` (never a request header); interpolated values are JSON-stringified or shell-quoted; a real token may
appear only in a snippet whose client has no variable expansion (today only Claude Desktop), only when `token` is passed,
and the test asserts which snippets contain it. Snippets are `<pre tabindex=0><code id>` with a `data-copy` button
that `admin.js` reveals.

## OAuth consent pages (P5-04)

`src/consent.tsx` holds `ConsentPage` and `ApprovalsPage`, pure views rendered by the HTTP app's consent screen
(`packages/http-app/src/oauth/consent.ts`, routes `/oauth/consent` and `/oauth/approvals`), not `/admin` screens: they
use the same session (`adminUiDeps` is shared), CSRF field, `Layout` and stylesheet, but their forms are checked by the
consent screen, not `kit.form`. The consent page's CSP is `consentCsp(source)` (the UI policy with one more
`form-action` source, the client's redirect origin); `isUiCsp` tells the app's security middleware to keep it. The
client name is untrusted text: render it as a child only. Tests: `test/consent.test.tsx` (axe-core, escaping, CSP
helpers) and `packages/http-app/test/authz/consent-suite.ts`.

## Rules

- **Escaping.** Strings go into JSX as children or attribute values and are escaped by Hono. Never use `raw()`, the
  `hono/html` helpers or `dangerouslySetInnerHTML`. `node scripts/check-ui-escaping.ts` (part of `pnpm lint`) fails on
  them.
- **Links.** `href` and `action` values go through `localHref` (the components do this for you): same-origin paths
  only. Never build a link from a request value without it.
- **No inline script or style.** The CSP (`UI_CSP`) has no `unsafe-inline` and no nonces. Styles go in
  `assets/admin.css`, behaviour in `assets/admin.js`. After editing either, run `pnpm ui:assets`. The generated file
  carries content-hashed names and SRI. `pnpm lint` fails if it is stale.
- **Works without JavaScript.** The script only enhances (copy buttons). Confirmations use `ConfirmAction`
  (`<details>`), not `confirm()`. `SecretOnce` shows a new secret selectable and adds a copy button when the script
  runs.
- **Accessibility.** Use the components: they label every control, tie hints and errors with `aria-describedby`, give
  tables captions and column scopes, and keep 44 px touch targets. Use real `<button>`s and `<a>`s. Add the new page
  to `test/a11y.test.tsx` (axe-core). New colours go in the token blocks of `admin.css`; `test/contrast.test.ts` checks
  every pair at 4.5:1 in light and dark.
- **Phone first.** Layouts are single-column by default. Tables scroll sideways inside `.table-wrap`. Test at 320 px.
- **Errors.** Throwing gives the generic 500 page with the request id (no message, no stack). Use
  `errorPage(status, requestId, viewer)` for expected 403/404 cases.
- **Role checks.** `kit.page` / `kit.form` gate the page. The admin API checks again on every call, which also makes
  it the source of truth for fine-grained rules (admins vs owners, self-changes).

- **Secrets.** A New Relic key is read only from a POST body (`type=password`, `autocomplete="off"`) and passed to the
  admin API. Never give a key field a `value`, never copy it into the values of a form shown again, a hidden field, a
  URL, a flash or a log. A new secret (device token) is rendered once, with `SecretOnce`, on the answer to the POST
  that created it: never redirect with it. Pages are `no-store`.
- **Single-use handles (`kit.issueOnce`).** A page that shows a form whose effect must not repeat stores a `ui-once:`
  row (2 h). Since P4-19 a HEAD request stores none, and a user holds at most `ONCE_MAX_OUTSTANDING` (10): past that the
  page reuses one of the open handles (a second tab then gets the normal "already used" answer). `OnceStore.list`
  supplies the count (a read, not a write).
- **API errors.** Show only the API's `error.message` (redacted, never echoing input) or fixed text (`formMessage`);
  map `error.field` to the form field. `502` means New Relic could not be asked and nothing changed.

## Tests

- `packages/admin-ui/test`: components (DOM via jsdom, snapshots, hostile strings), the kit (forms, CSRF, flash,
  `callAdmin`), the screens against a scripted admin API (`screens-fixture.ts`: what each page asks for and each form
  sends, gating, confirmations, error mapping, secrets), axe-core on every page and state, token contrast.
- `packages/http-app/test/authz/ui-screens.test.ts`: the screens on the whole app with storage (HTTP app and Worker):
  a personal setup through the forms, member gating, CSRF/origin refusals, confirmations, the leak scan.
- `packages/http-app/test/authz/ui.test.ts`: the pages in the authorization matrix, on the HTTP app and in workerd.
  Every UI route must send strangers to sign-in and carry the full header set.
- `apps/cli/test/serve-identity.test.ts`: the overview and an asset on a real `serve`.
- `e2e/` (P4-11, `pnpm test:e2e`, Playwright + Chromium, outside `pnpm test`): the real built `serve` with a mock IdP and
  a NerdGraph stand-in; one spec drives the whole panel at 1280 px and 320 px and fails on CSP / Trusted Types
  violations (`securitypolicyviolation` plus console errors), uncaught errors, failed requests and horizontal overflow.
  `member-key.spec.ts` covers the member's "Change key" page, `oauth.spec.ts` the consent pages (P8-136).
  It also checks the copy button (clipboard). `pnpm e2e:screenshots` rewrites `docs/guide/images/` in light and dark;
  secret-looking blocks (the token, client snippets) are masked in the pictures. Run it after changing page headers,
  the CSP, forms or the layout. HTTP tests cannot see browser behaviour: it found that `Referrer-Policy: no-referrer`
  made browsers send `Origin: null` on every form POST (see `UI_REFERRER_POLICY`).

P4-12: `pnpm scan:zap` runs an OWASP ZAP baseline against a local instance (see CONTRIBUTING.md); accepted alerts are in `.zap/rules.tsv`.
