# LiBot remote survey pilot

## Before inviting participants

- Deploy both the frontend and backend. Check the production study route and API together. The old /survey/broker link opens an illustrated preview. Use /survey for live capture.
- Use the single-worker Railway service. Private previews are kept in process memory. Restarts clear sessions and multiple replicas would need shared storage or sticky routing. Keep the study on one replica. Server processing shares capacity with regular jobs. Set SURVEY_DISABLED=1 and restart to stop new study sessions. Production authentication must allow buyers on survey routes.
- Have the study owner approve the photo notice and account retention terms. Regular buyer registration collects contact details and preferences. Participation requires a buyer account. No broker verification, property or publication is involved. Keep the survey voluntary. Never ask for credentials or participant room images.
- Run a pilot in Safari on iPhone and Chrome on Android, using a permitted room with no people or sensitive items. Try an existing buyer and a new buyer. Confirm both return to /survey, the consent box gates the camera, and blocked permissions can be retried. Confirm inactive or nonbuyer accounts cannot start.
- Check the seven rows in landscape with 8, 8, 6, 1, 8, 6 and 1 shots. Check resuming after closing the camera. Test an interrupted upload and retry in the same tab. Time upload separately from queueing and processing. Inspect the door, ceiling, floor, seams and reconstruction notice. Check preview deletion and expiry. Confirm no study listing or cloud media was created.
- Test the Google Form from a signed-out browser on a separate phone. Confirm acceptance of responses, study information, four respondent groups and N/A options before recruitment. Do not submit test responses into the research dataset.
- Start with staggered sessions. Pilot concurrency and queue time before increasing group sizes. The processor uses one job at a time by default. A full queue or memory limit can prompt a retry. Never promise a one-minute result.

## Study scope

Use the same task for IT experts, BSCS faculty, real estate brokers and prospective buyers. Account role controls camera access. Respondent group is self-reported on the questionnaire. Share only the participant instructions after the pilot passes. Provide a researcher contact in the invitation.

Record failed attempts separately from successful ones. Use random codes and aggregate observations. Do not correlate questionnaire answers with account identifiers or room photos. The observation sheet is for pilots or voluntary feedback and does not collect telemetry automatically.

This task evaluates buyer sign-in, live capture, generation and preview. Property management, actual broker verification, negotiations and appointment scheduling require separate tasks and should not be reported as evaluated by this survey.
