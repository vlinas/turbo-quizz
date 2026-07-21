import prisma from "../db.server";

/**
 * Load a quiz (scoped to shop) and filter submitted quiz answers down to
 * ones that actually exist on that quiz. Public storefront AI endpoints
 * must only accept real quiz content — otherwise they can be abused as a
 * free LLM proxy with arbitrary prompts.
 *
 * Returns null if the quiz doesn't exist, otherwise { quiz, validAnswers }.
 */
export async function loadQuizWithValidAnswers(shop, quizId, submittedAnswers) {
  const parsedQuizId = parseInt(quizId, 10);
  if (!shop || typeof shop !== "string" || isNaN(parsedQuizId)) return null;

  const quiz = await prisma.quiz.findFirst({
    where: { quiz_id: parsedQuizId, shop, deleted_at: null },
    include: {
      questions: {
        include: {
          answers: {
            select: { answer_text: true, action_data: true },
          },
        },
      },
    },
  });
  if (!quiz) return null;

  // question_text -> Set of valid answer_texts
  const answerMap = new Map();
  for (const q of quiz.questions) {
    answerMap.set(q.question_text, new Set(q.answers.map((a) => a.answer_text)));
  }

  const validAnswers = (Array.isArray(submittedAnswers) ? submittedAnswers : [])
    .slice(0, 15)
    .filter(
      (a) =>
        a &&
        typeof a.question === "string" &&
        typeof a.answer === "string" &&
        answerMap.get(a.question)?.has(a.answer)
    );

  return { quiz, validAnswers };
}

/**
 * All product/collection titles that legitimately belong to a quiz
 * (pools + per-answer action_data). Used to validate client-supplied
 * product lists on public endpoints.
 */
export function getAllowedItemTitles(quiz) {
  const titles = new Set();
  const poolItems = [
    ...(Array.isArray(quiz.product_pool) ? quiz.product_pool : []),
    ...(Array.isArray(quiz.collection_pool) ? quiz.collection_pool : []),
  ];
  for (const item of poolItems) {
    if (item?.title) titles.add(item.title);
  }
  for (const q of quiz.questions) {
    for (const a of q.answers) {
      const actionItems = [
        ...(Array.isArray(a.action_data?.products) ? a.action_data.products : []),
        ...(Array.isArray(a.action_data?.collections) ? a.action_data.collections : []),
      ];
      for (const item of actionItems) {
        if (item?.title) titles.add(item.title);
      }
    }
  }
  return titles;
}
