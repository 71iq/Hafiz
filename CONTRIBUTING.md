# Contributing

Hafiz is not accepting outside code contributions or unsolicited pull requests yet.

Issues are welcome:

- Bug reports
- Content corrections
- Accessibility problems
- Feature requests
- Production-readiness or documentation issues

Open issues at https://github.com/71iq/Hafiz/issues.

Unsolicited pull requests may be closed without review. If a maintainer asks you to open a pull request for a specific issue, keep it narrowly scoped to that request.

## Local Development & Verification

Local reading and SQLite persistence work offline with no `.env` file. For optional cloud sync or auth testing, copy `.env.example` to `.env`.

Common local commands:

```bash
npm install
npm run web               # Start the Expo web client
npm run check             # Fast local gate: typecheck, lint, boundaries, script tests
npm run test:unit         # Run the Jest unit test suite
npm run test:scripts      # Run fast Node script tests in parallel
npm run format:changed    # Format only git-modified/untracked files with Prettier
npm run build:web         # Static Expo web export
```

For targeted test runs while iterating:

```bash
npm run test:unit -- --runTestsByPath tests/unit/<suite>.test.ts
```

Before pushing or opening an invited PR, run `npm run check` and the relevant Jest tests, and verify `git diff --check` is clean.
