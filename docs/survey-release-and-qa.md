# LiBot survey release history and local QA

## Release history for the thesis team

All times are UTC on 22 December 2026. The timeline uses the supplied aggregate checkpoint and Vercel ready times. The [study invitation](https://libot-weld.vercel.app/survey) and [questionnaire](https://forms.gle/bnLMqT1GAuNxZTuR9) kept the same addresses.

| Time | Observation |
| --- | --- |
| 11:03 | The recorded aggregate was one questionnaire response. The earlier invitation focused on live capture and a private preview. |
| 12:02:53 | The first expanded release (57f8e08) was ready. It added buyer exploration and fictional broker practice alongside capture. |
| 12:29:36 | Release 3cb4043f71c363ad6c124a3be55f5a608715de99 was ready. It organized activities into Explore, Live capture, Practice and Feedback. It includes a tutorial and optional group selection. |

The first recorded response predates both expanded releases. Release times show when versions became available. They cannot identify which version someone loaded, what they tried, or which activities they completed. This note makes no participant classifications, exclusions or changes to the research procedure. No individual responses were accessed.

## Local checks on the four-step version

Chrome ran against a separate app copy with local Firebase Authentication and Firestore emulators, project rules, fictional listings and test identities. The isolated survey service used an emulator identity check with the real image processing and stitching code. No production backend restart, publication, participant images or questionnaire submissions were involved.

Start at /survey and use a regular buyer account. The broker option is a suggested practice track under that buyer login. A broker account cannot start participant capture. The separate /survey/broker demonstration is preview-only.

| Step 2 scenario | General walkthrough | Real estate broker |
| --- | --- | --- |
| Generate from 38 synthetic frames | Private preview in 61.1 s | Private preview in 60.9 s |
| Skip capture | Feedback reached | Feedback reached |
| Camera access denied | Feedback reached | Feedback reached |
| Simulate processing failure after capture | Feedback reached | Feedback reached |

For each scenario, the tester used Continue after a preview or Skip after leaving the camera, then skipped Practice to reach Step 4 and opened the LiBot Usability Survey without submitting. The preview does not advance automatically. Timings start at Finish & generate and end when the preview controls appear. They exclude taking photos. One earlier development run returned to Step 1 during a timeout. The cause was not established. Both subsequent runs completed. Two local observations do not predict production speeds, concurrent capacity or real room image quality.

## Regression checks

- On desktop and mobile, search a seeded district, follow the listing link, open and dismiss offer and viewing dialogs, and open a room tour. A district must appear in the address to match.
- Open the navigation drawer and account or notification panels. Check Escape, focus return and resizing to desktop. In a resized panorama, turn right and press Home. The rendered image matched the original pixel for pixel.
- Check buyer redirection from admin, inactive account rejection, broker listings and tour management, tour creation entry, and administrator dashboard and buyer list. These were access and navigation checks. No real transactions or administrative actions were performed.
- Exercise the tutorial, all group selectors, camera consent, simulated wake lock and preserving a shot after leaving the camera. Physical sensor calibration, Safari, actual power management and production authentication remain unverified.
- Local production build, TypeScript, lint for src and tests, and 87 Node tests passed. Python ran 145 tests with 144 passing and one private-photo test skipped. Local production routes returned HTTP 200 for home, login, survey, buyer properties, broker creation and admin. The responsive home image returned 18,042 bytes at 640 px and 53,486 at 1200 px in WebP.

- Separate runs followed Sign in from the invitation and completed the fictional transaction through Continue to feedback in both tracks, including a future viewing time.
