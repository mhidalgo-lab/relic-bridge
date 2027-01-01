// SPDX-License-Identifier: Apache-2.0
// The member's "Change key" page in a real Chromium, at 1280 px and 320 px: the project default is offered only while
// the grant uses it, a key an administrator chose is named as such, and a page left open from before a change is refused
// with the reason. The rule itself is tested in packages/http-app/test/authz/member-key-switching.test.ts.
import { expect, type Page, test } from '@playwright/test';
import {
  FAKE_KEY_EU,
  FAKE_KEY_MEMBER,
  FAKE_KEY_US,
  MEMBER_EMAIL,
  startServer,
  type TestServer,
} from './server.ts';
import { watch } from './watch.ts';

const DEFAULT = 'The project default';
const PINNED = 'The key an administrator chose (current)';
const MINE = /^My key/;

let server: TestServer;
test.beforeAll(async () => {
  server = await startServer();
});
test.afterAll(async () => {
  await server?.stop();
});

async function create(path: string, body: unknown): Promise<string> {
  const res = await fetch(`${server.base}/api/admin/v1${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${server.adminToken}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { data: { id: string } }).data.id;
}

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `horizontal overflow on ${page.url()}`).toBeLessThanOrEqual(0);
}

test('member: change the key of a grant', async ({ page, context }) => {
  const w = await watch(page);
  const shared = await create('/credentials', { label: 'Shared', region: 'US', apiKey: FAKE_KEY_US });
  const narrow = await create('/credentials', { label: 'Narrow', region: 'US', apiKey: FAKE_KEY_EU });
  const projectId = await create('/projects', {
    slug: 'work',
    defaultAccountId: 1000001,
    allowedAccountIds: [1000001, 1000002],
    defaultCredentialId: shared,
  });
  const userId = await create('/users', { email: MEMBER_EMAIL, role: 'member' });
  const onDefault = await create('/grants', { projectId, userId, label: 'on the default' });
  const pinned = await create('/grants', { projectId, userId, label: 'pinned', credentialId: narrow });

  server.idp.user = { sub: 'member-sub', email: MEMBER_EMAIL, email_verified: true, name: 'Mia Member' };
  await page.goto(`${server.base}/auth/login`);
  await page.getByRole('link', { name: /^Sign in with/ }).click();
  await expect(page).toHaveURL(`${server.base}/admin`);
  await page.goto(`${server.base}/admin/me/keys/new`);
  await page.getByLabel('Name', { exact: true }).fill('My key');
  await page.getByLabel('Region', { exact: true }).selectOption('US');
  await page.getByLabel('User API key', { exact: true }).fill(FAKE_KEY_MEMBER);
  await page.getByRole('button', { name: 'Check and add' }).click();
  await expect(page.getByText('Key added. New Relic accepted it.')).toBeVisible();

  const select = page.getByLabel('Key', { exact: true });
  const open = async (grantId: string) => {
    await page.goto(`${server.base}/admin/me/grants/${grantId}`);
    await expectNoHorizontalScroll(page);
  };
  const expectOptions = (options: (string | RegExp)[]) =>
    expect(select.locator('option')).toHaveText(options);
  const save = async () => {
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).toHaveURL(`${server.base}/admin/me`);
  };
  const chooseMine = async () => {
    const value = await select.locator('option', { hasText: MINE }).getAttribute('value');
    await select.selectOption(value);
    await save();
  };

  await test.step('a key an administrator chose: saving it unchanged is fine, the default is not offered', async () => {
    await open(pinned);
    await expectOptions([PINNED, MINE]);
    await expect(select).toHaveValue(narrow);
    await save();
    await open(pinned);
    await chooseMine();
    await open(pinned);
    await expectOptions([MINE]);
  });

  await test.step('the project default: offered until the member chooses their own key', async () => {
    const stale = await context.newPage();
    await stale.goto(`${server.base}/admin/me/grants/${onDefault}`);
    await open(onDefault);
    await expectOptions([DEFAULT, MINE]);
    await chooseMine();
    await open(onDefault);
    await expectOptions([MINE]);

    await stale.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(
      stale.getByText('only an administrator can put a grant back on the project default').first(),
    ).toBeVisible();
    await expectNoHorizontalScroll(stale);
    await stale.close();
  });

  w.assertClean();
});
