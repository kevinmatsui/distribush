# Source adapter fixtures (T07)

Responses replayed by `tests/helpers/fixture-fetch.ts`. Tests never call a live API (CLAUDE.md rule 6).

These files follow the documented response shapes of the Reddit Data API (`/api/v1/access_token`,
`/r/{sub}/search`, `/r/{sub}/new`, `Listing`/`t3` objects) and the YouTube Data API v3 (`search.list`,
`videos.list`), trimmed to the fields the adapters read plus a few they ignore. All names, ids, handles and
text are fake. To refresh them from a real account, record responses with the owner's own credentials
outside CI, strip tokens and personal data, and keep the same file names.
