/**
 * The properties of a `survey sent` event for a survey this app draws itself
 * (PostHog "Presentation: API"), in the shape PostHog's Surveys tab reads
 * (posthog.com/docs/surveys/implementing-custom-surveys): each answer under
 * its question's id, the same answers by position for older readers, the
 * questions, and one id per submission. Ratings are sent as text.
 *
 * @param {string} surveyId
 * @param {Array<{ id: string, question: string, response: string }>} answers - in the survey's question order
 */
export function surveySentProperties(surveyId, answers) {
  const properties = {
    $survey_id: surveyId,
    $survey_completed: true,
    $survey_submission_id:
      globalThis.crypto?.randomUUID?.() ?? `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    $survey_questions: answers.map(({ id, question }) => ({ id, question })),
  };
  answers.forEach(({ id, response }, index) => {
    properties[`$survey_response_${id}`] = response;
    properties[`$survey_response_${index}`] = response;
    if (index === 0) properties.$survey_response = response;
  });
  return properties;
}
