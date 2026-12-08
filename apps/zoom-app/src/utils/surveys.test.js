import { describe, it, expect } from 'vitest';
import { surveySentProperties } from './surveys';

describe('surveySentProperties', () => {
  it('sends each answer under its question id and its position, with the questions and one submission id', () => {
    const props = surveySentProperties('s-1', [
      { id: 'q-rating', question: 'How?', response: '4' },
      { id: 'q-change', question: 'What?', response: 'Bigger Start' },
    ]);
    expect(props).toMatchObject({
      $survey_id: 's-1',
      $survey_completed: true,
      $survey_questions: [
        { id: 'q-rating', question: 'How?' },
        { id: 'q-change', question: 'What?' },
      ],
      '$survey_response_q-rating': '4',
      '$survey_response_q-change': 'Bigger Start',
      $survey_response: '4',
      $survey_response_0: '4',
      $survey_response_1: 'Bigger Start',
    });
    expect(props.$survey_submission_id).toEqual(expect.any(String));
    expect(surveySentProperties('s-1', []).$survey_submission_id).not.toBe(props.$survey_submission_id);
  });
});
