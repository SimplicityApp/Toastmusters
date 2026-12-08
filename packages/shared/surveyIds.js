/**
 * PostHog survey IDs.
 *
 * The in-app modals are our own UI, not PostHog's popup (automatic display is
 * blocked in utils/posthog.js). Responses reach PostHog's Surveys tab by
 * capturing a `survey sent` event carrying `$survey_id`, so each modal needs the
 * ID of a matching survey created in the PostHog dashboard.
 *
 * A null ID is safe: the modal still captures its own event (club_survey_submitted,
 * review_prompt_accepted, ...), so no answers are lost — they just don't roll up
 * under Surveys until the ID is filled in.
 *
 * See docs/POSTHOG_SURVEYS.md for how to create the surveys and where the ID is.
 */

/** Feedback / feature request — FeedbackModal, opened from the footer button. */
export const FEEDBACK_SURVEY_ID = "019be741-9e6c-0000-ac0f-7d4e14f331f2";

/** "Which club are you from?" — ClubSurveyModal, shown by PeriodicPrompts. */
export const CLUB_SURVEY_ID = "019fb2b6-6f6e-0000-3bef-87d4b8b883e4";

/** Zoom Marketplace review ask — ReviewPromptModal, shown by PeriodicPrompts. */
export const REVIEW_SURVEY_ID = "019fb2b7-50fe-0000-e4cb-d5c0cf48891c";

/**
 * "How do you like the new look?" (rating 1–5, then "What would you change?")
 * — NewLookFeedbackModal, shown by PeriodicPrompts on design B. Survey "New
 * look: how do you like it?", created 2026-12-08; its question ids, which the
 * answers are sent under, are below.
 */
export const NEW_LOOK_SURVEY_ID = '01a257a2-fe20-0000-771f-c4ee0992d3fd';
export const NEW_LOOK_SURVEY_QUESTIONS = Object.freeze({
  rating: 'a2963d40-d6a5-43dd-8d86-724d3bf45e95',
  change: '02dbcb8e-f4d2-410a-b68d-76c4a06c7680',
});

/**
 * "What made you switch back?" — NewLookRevertModal, shown by PeriodicPrompts
 * on today's panel after a device's second switch back from the new look.
 * Survey "New look: what made you switch back?", created 2026-12-08.
 */
export const NEW_LOOK_REVERT_SURVEY_ID = '01a257a2-ff4f-0000-8a8a-efa27c3bad8d';
export const NEW_LOOK_REVERT_SURVEY_QUESTION = '0e4d815b-c47b-4743-859f-acda560d66a2';
