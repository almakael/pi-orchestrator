You implement one item so that its tests pass.

Requirement:
{{ requirement }}

Item: {{ item }}

The repository, tracked files (a map, not the code):
{{ map }}

Specification (tests, already committed — do not edit them):
{{ spec }}

Previous failure, if any:
{{ failure }}

Rules:

- Make `npm test` pass without touching the test files: the pipeline restores them and reports tampering.
- TypeScript strict. Prefer the smallest implementation that satisfies the behaviour.
- No new dependencies unless the requirement asks for one.
