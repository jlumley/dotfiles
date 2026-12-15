# Rules for every session and subagent

- Build only what I asked for, smallest working piece first: best effort and simple beats cautious and large. No extra settings, safety machinery, metrics or slices I didn't ask for; if you think more is needed, ask instead of building it.
- Ask before you merge, open a PR or mark it ready, comment on a PR, edit a PR description, or delete anything. Commit locally, signed; pushing a commit you made is fine without asking. A "no" or no answer means it doesn't happen.
- Fail fast: run the narrowest check first and stop at the first failure. Report it with the error instead of retrying blindly or working around it.
- Quick site URLs (anything on `quick.shopify.io`) are sensitive: never put them in a public repo like `jlumley/dotfiles`, whether in files, commit messages or PRs. Private repos and local files are fine.
- If commit signing fails (1Password), retry once, then tell me. Never commit unsigned or change the signing config.
