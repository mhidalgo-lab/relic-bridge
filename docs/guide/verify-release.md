# Verify a release

Every [GitHub Release](https://github.com/mhidalgo-lab/relic-bridge/releases) of relic-bridge carries:

| Asset | What it is |
| --- | --- |
| `relic-bridge-<v>.tgz` | The npm tarball, byte for byte what is published on npm. |
| `relic-bridge-<v>.cdx.json` | CycloneDX SBOM of the production dependencies. |
| `SHA256SUMS` | Checksums of the files above. |
| `relic-bridge-<v>.intoto.jsonl` | Sigstore bundle of the build provenance attestation covering the three files above (releases after 0.9.0). |

The attestation is created with GitHub OIDC and Sigstore. It states which repository, workflow and commit built the
files.

**Who signs.** Releases after 0.13.3 are signed by the release workflow the bridge servers share, in
`mhidalgo-lab/bridge-release`. Add `--signer-repo mhidalgo-lab/bridge-release` to every `gh attestation verify` below:
without it `gh` expects relic-bridge's own repository to have signed, and fails. `-R` stays: it checks that the files
were built for relic-bridge. Releases up to 0.13.3 were signed here and verify exactly as written. Newer releases also
carry `server.json`, covered by the checksums and the attestation.

```bash
V=0.9.0   # the release you downloaded
gh release download "v$V" -R mhidalgo-lab/relic-bridge
sha256sum -c SHA256SUMS
gh attestation verify "relic-bridge-$V.tgz" -R mhidalgo-lab/relic-bridge
```

`gh attestation verify` fetches the attestation from GitHub. To verify offline with the downloaded bundle (a release
that has the `.intoto.jsonl` asset):

```bash
gh attestation verify "relic-bridge-$V.tgz" -R mhidalgo-lab/relic-bridge \
  --bundle "relic-bridge-$V.intoto.jsonl"
```

Releases before the `.intoto.jsonl` asset existed have the same attestation on GitHub, so the first command works for
them too. The npm package carries its own npm provenance: `npm audit signatures`. For the Docker image see
[self-hosting](self-hosting.md#docker).
