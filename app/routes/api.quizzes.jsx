import { json } from "@remix-run/node";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";

/**
 * GET /api/quizzes - List all quizzes for the shop
 */

export async function loader({ request }) {
  const { session } = await authenticate.admin(request);

  try {
    const quizzes = await prisma.quiz.findMany({
      where: {
        shop: session.shop,
        deleted_at: null,
      },
      include: {
        questions: {
          include: {
            answers: true,
          },
          orderBy: {
            order: 'asc',
          },
        },
        _count: {
          select: {
            quiz_sessions: true,
          },
        },
      },
      orderBy: {
        created_at: 'desc',
      },
    });

    // Calculate completion stats for all quizzes in two grouped queries
    const [sessionCounts, completedCounts] = await Promise.all([
      prisma.quizSession.groupBy({
        by: ["quiz_id"],
        where: { shop: session.shop },
        _count: { _all: true },
      }),
      prisma.quizSession.groupBy({
        by: ["quiz_id"],
        where: { shop: session.shop, is_completed: true },
        _count: { _all: true },
      }),
    ]);

    const sessionCountMap = new Map(sessionCounts.map((s) => [s.quiz_id, s._count._all]));
    const completedCountMap = new Map(completedCounts.map((s) => [s.quiz_id, s._count._all]));

    const quizzesWithStats = quizzes.map((quiz) => {
      const totalSessions = sessionCountMap.get(quiz.quiz_id) || 0;
      const completedSessions = completedCountMap.get(quiz.quiz_id) || 0;
      const completionRate = totalSessions > 0
        ? Math.round((completedSessions / totalSessions) * 100)
        : 0;

      return {
        ...quiz,
        stats: {
          totalSessions,
          completedSessions,
          completionRate,
        },
      };
    });

    return json({
      success: true,
      quizzes: quizzesWithStats
    });
  } catch (error) {
    console.error("Error fetching quizzes:", error);
    return json({
      success: false,
      error: "Failed to fetch quizzes"
    }, { status: 500 });
  }
}

// Quiz creation lives in the /app/quiz/new action. The POST handler that
// used to live here predated the schema (string quiz_id, removed status
// column) and would have thrown on every call.
