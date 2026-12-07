# Complaint miner fixtures (T08)

Hand-made review exports with clearly fake products ("Fakeflow", "Billbot") and fake reviewers. The
column layouts follow the public export formats of the App Store (via review export tools), Trustpilot's
business review export and G2's review export, so the mapping guesser is exercised on realistic headers.

- `appstore-fakeflow.csv`: no subject column (the subject comes from the import form), no URLs (rows get
  synthetic `reviews.invalid` key URLs), one row without text and one with a bad rating.
- `trustpilot-billbot.csv`: review ids and one real-looking review URL.
- `g2-export.csv`: a `Product` column (subject per row) and a "What do you dislike?" column (mapped as cons);
  one row with no product, which is skipped unless the form sets a default subject.

The mock AI provider clusters these with keyword rules (`lib/ai/providers/mock-complaints.ts`); tests
never call a live model (CLAUDE.md rule 6).
