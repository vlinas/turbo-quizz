import { json } from "@remix-run/node";
import prisma from "../db.server";
import { rateLimit, getClientIp } from "../utils/rate-limit.server";

/**
 * Storefront API for quiz sessions
 * POST /api/quiz-sessions {action: "impression"} - Track a quiz view
 * POST /api/quiz-sessions {action: "start"} - Start a new quiz session
 * POST /api/quiz-sessions {action: "answer"} - Record an answer selection
 * POST /api/quiz-sessions {action: "complete"} - Mark session as completed
 *
 * Public (called by the theme widget). impression/start require a shop
 * parameter that must match the quiz owner; answer/complete are keyed by
 * the unguessable session_id and validated against the stored session.
 */

// Basic shape guard for the myshopify domain sent by the widget
function isValidShopDomain(shop) {
  return typeof shop === "string" && /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shop);
}

// CORS headers
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export async function loader({ request }) {
  // Handle OPTIONS requests for CORS preflight
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: corsHeaders
    });
  }

  return json(
    { error: "Method not allowed. Use POST for actions." },
    {
      status: 405,
      headers: corsHeaders,
    }
  );
}

export async function action({ request }) {
  const { method } = request;

  if (!rateLimit(`sessions:${getClientIp(request)}`, 120, 60 * 1000)) {
    return json({
      success: false,
      error: "Too many requests"
    }, {
      status: 429,
      headers: { ...corsHeaders, "Retry-After": "60" },
    });
  }

  try {
    const data = await request.json();
    const { action: actionType } = data;

    if (method !== "POST") {
      return json({
        success: false,
        error: "Method not allowed"
      }, {
        status: 405,
        headers: corsHeaders
      });
    }

    switch (actionType) {
      case "impression":
        return handleImpression(data);
      case "start":
        return handleStart(data);
      case "answer":
        return handleAnswer(data);
      case "complete":
        return handleComplete(data);
      case "email":
        return handleEmail(data);
      default:
        return json({
          success: false,
          error: "Invalid action type"
        }, {
          status: 400,
          headers: corsHeaders
        });
    }
  } catch (error) {
    console.error("Error in quiz-sessions:", error);
    return json({
      success: false,
      error: "Internal server error"
    }, {
      status: 500,
      headers: corsHeaders
    });
  }
}

/**
 * Track quiz impression (view)
 */
async function handleImpression(data) {
  const { quiz_id, shop } = data;

  if (!quiz_id || !isValidShopDomain(shop)) {
    return json({
      success: false,
      error: "quiz_id and shop are required"
    }, {
      status: 400,
      headers: corsHeaders
    });
  }

  const parsedQuizId = parseInt(quiz_id, 10);
  if (isNaN(parsedQuizId)) {
    return json({
      success: false,
      error: "Invalid quiz_id format"
    }, {
      status: 400,
      headers: corsHeaders
    });
  }

  try {
    const quiz = await prisma.quiz.findFirst({
      where: {
        quiz_id: parsedQuizId,
        shop: shop.toLowerCase(),
        is_active: true,
        deleted_at: null,
      },
    });

    if (!quiz) {
      return json({
        success: false,
        error: "Quiz not found"
      }, {
        status: 404,
        headers: corsHeaders
      });
    }

    // Update daily analytics (impression only)
    await updateDailyAnalytics(parsedQuizId, quiz.shop, 'impression');

    return json({
      success: true,
    }, {
      headers: corsHeaders
    });
  } catch (error) {
    console.error("Error tracking impression:", error);
    return json({
      success: false,
      error: "Failed to track impression"
    }, {
      status: 500,
      headers: corsHeaders
    });
  }
}

/**
 * Start a new quiz session
 */
async function handleStart(data) {
  const { quiz_id, shop, customer_id, page_url, user_agent } = data;

  if (!quiz_id || !isValidShopDomain(shop)) {
    return json({
      success: false,
      error: "quiz_id and shop are required"
    }, {
      status: 400,
      headers: corsHeaders
    });
  }

  // Convert quiz_id to integer
  const parsedQuizId = parseInt(quiz_id, 10);
  if (isNaN(parsedQuizId)) {
    return json({
      success: false,
      error: "Invalid quiz_id format"
    }, {
      status: 400,
      headers: corsHeaders
    });
  }

  // Verify quiz exists for this shop and is published
  const quiz = await prisma.quiz.findFirst({
    where: {
      quiz_id: parsedQuizId,
      shop: shop.toLowerCase(),
      is_active: true,
      deleted_at: null,
    },
  });

  if (!quiz) {
    return json({
      success: false,
      error: "Quiz not found"
    }, {
      status: 404,
      headers: corsHeaders
    });
  }

  // Check if there's a recent incomplete session from this customer/browser
  // to prevent duplicate session creation on retry
  let session = null;

  if (customer_id) {
    // Look for recent incomplete session from same customer
    session = await prisma.quizSession.findFirst({
      where: {
        quiz_id: parsedQuizId,
        shop: quiz.shop,
        customer_id: customer_id,
        is_completed: false,
        started_at: {
          // Within last 5 minutes
          gte: new Date(Date.now() - 5 * 60 * 1000),
        },
      },
      orderBy: {
        started_at: 'desc',
      },
    });
  }

  // Create session only if no recent one exists
  if (!session) {
    session = await prisma.quizSession.create({
      data: {
        // crypto-random: the session_id acts as the bearer credential for
        // the answer/complete actions, so it must not be guessable
        session_id: `session-${crypto.randomUUID()}`,
        quiz_id: parsedQuizId,
        shop: quiz.shop,
        customer_id: customer_id || null,
        page_url: page_url || null,
        user_agent: user_agent || null,
      },
    });

    // Update daily analytics (impressions/starts) only for new sessions
    await updateDailyAnalytics(parsedQuizId, quiz.shop, 'start');
  }

  return json({
    success: true,
    session_id: session.session_id,
    message: "Quiz session started"
  }, {
    status: 201,
    headers: corsHeaders
  });
}

/**
 * Record an answer selection
 */
async function handleAnswer(data) {
  const { session_id, answer_id, question_id, quiz_id } = data;

  if (!session_id || !answer_id || !question_id || !quiz_id) {
    return json({
      success: false,
      error: "session_id, answer_id, question_id, and quiz_id are required"
    }, {
      status: 400,
      headers: corsHeaders
    });
  }

  // Convert quiz_id to integer
  const parsedQuizId = parseInt(quiz_id, 10);
  if (isNaN(parsedQuizId)) {
    return json({
      success: false,
      error: "Invalid quiz_id format"
    }, {
      status: 400,
      headers: corsHeaders
    });
  }

  // Verify session exists
  const session = await prisma.quizSession.findUnique({
    where: { session_id },
  });

  if (!session) {
    return json({
      success: false,
      error: "Session not found"
    }, {
      status: 404,
      headers: corsHeaders
    });
  }

  // Verify answer exists
  const answer = await prisma.answer.findUnique({
    where: { answer_id },
    include: {
      question: true,
    },
  });

  if (!answer) {
    return json({
      success: false,
      error: "Answer not found"
    }, {
      status: 404,
      headers: corsHeaders
    });
  }

  // The answer must belong to the same shop and quiz as the session —
  // otherwise a caller could attach arbitrary answers to a session
  if (
    answer.question.shop !== session.shop ||
    answer.question.quiz_id !== session.quiz_id
  ) {
    return json({
      success: false,
      error: "Answer does not belong to this quiz"
    }, {
      status: 400,
      headers: corsHeaders
    });
  }

  // Check if answer already recorded for this question in this session
  const existing = await prisma.answerSelection.findFirst({
    where: {
      session_id,
      question_id,
    },
  });

  if (existing) {
    // Update existing selection
    await prisma.answerSelection.update({
      where: { id: existing.id },
      data: {
        answer_id,
        selected_at: new Date(),
      },
    });
  } else {
    // Create new selection
    try {
      await prisma.answerSelection.create({
        data: {
          session_id,
          answer_id,
          question_id,
          quiz_id: parsedQuizId,
          shop: session.shop,
        },
      });
    } catch (error) {
      console.error('[Record Answer] Failed to create selection:', error.message);
      throw error;
    }
  }

  return json({
    success: true,
    action_data: answer.action_data,
    message: "Answer recorded"
  }, {
    headers: corsHeaders
  });
}

/**
 * Mark quiz session as completed
 */
async function handleComplete(data) {
  const { session_id } = data;

  if (!session_id) {
    return json({
      success: false,
      error: "session_id is required"
    }, {
      status: 400,
      headers: corsHeaders
    });
  }

  // Verify session exists before updating (update() throws on missing rows)
  const existingSession = await prisma.quizSession.findUnique({
    where: { session_id },
  });

  if (!existingSession) {
    return json({
      success: false,
      error: "Session not found"
    }, {
      status: 404,
      headers: corsHeaders
    });
  }

  // Idempotent: completing an already-completed session must not inflate
  // the daily completion count
  if (existingSession.is_completed) {
    return json({
      success: true,
      message: "Quiz session already completed"
    }, {
      headers: corsHeaders
    });
  }

  const session = await prisma.quizSession.update({
    where: { session_id },
    data: {
      is_completed: true,
      completed_at: new Date(),
    },
  });

  // Update daily analytics (completions)
  await updateDailyAnalytics(session.quiz_id, session.shop, 'complete');

  return json({
    success: true,
    message: "Quiz session completed"
  }, {
    headers: corsHeaders
  });
}

/**
 * Store a captured email on a quiz session (email capture step)
 */
async function handleEmail(data) {
  const { session_id, email } = data;

  const trimmedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmedEmail) && trimmedEmail.length <= 254;

  if (!session_id || !emailValid) {
    return json({
      success: false,
      error: "session_id and a valid email are required"
    }, {
      status: 400,
      headers: corsHeaders
    });
  }

  const session = await prisma.quizSession.findUnique({
    where: { session_id },
  });

  if (!session) {
    return json({
      success: false,
      error: "Session not found"
    }, {
      status: 404,
      headers: corsHeaders
    });
  }

  await prisma.quizSession.update({
    where: { session_id },
    data: { customer_email: trimmedEmail },
  });

  return json({
    success: true,
    message: "Email saved"
  }, {
    headers: corsHeaders
  });
}

/**
 * Update daily analytics summary
 */
async function updateDailyAnalytics(quizId, shop, type) {
  // UTC midnight — matches how order attribution dates are bucketed so
  // daily aggregations line up regardless of server timezone
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);

  // Use atomic upsert with increment to prevent race conditions
  // Impression = customer sees quiz (one event only)
  // Start = customer starts quiz (also counts as impression)
  // Complete = customer finishes quiz

  const incrementData = {};

  if (type === 'impression') {
    incrementData.impressions = { increment: 1 };
  } else if (type === 'start') {
    // Start is also an impression (customer sees quiz when starting)
    incrementData.impressions = { increment: 1 };
    incrementData.starts = { increment: 1 };
  } else if (type === 'complete') {
    incrementData.completions = { increment: 1 };
  }

  await prisma.quizAnalyticsSummary.upsert({
    where: {
      quiz_id_shop_date: {
        quiz_id: quizId,
        shop: shop,
        date: today,
      },
    },
    update: incrementData,
    create: {
      quiz_id: quizId,
      shop: shop,
      date: today,
      impressions: type === 'impression' || type === 'start' ? 1 : 0,
      starts: type === 'start' ? 1 : 0,
      completions: type === 'complete' ? 1 : 0,
    },
  });
}
