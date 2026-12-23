---
"relic-bridge": patch
---

Releases run in the workflow shared by the bridge servers. The release files and the Docker image are now signed by
`mhidalgo-lab/bridge-release`: add `--signer-repo mhidalgo-lab/bridge-release` when you verify them with
`gh attestation verify`. The image also gets an `X.Y` tag.
