import { json } from "@remix-run/node";
import prisma from "../db.server";
import { getClaudeClient, CLAUDE_MODEL } from "../utils/claude.server";
import { rateLimit, getClientIp } from "../utils/rate-limit.server";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const MAX_ANSWERS = 20;
const MAX_ANSWER_LENGTH = 300;

export async function loader({ request }) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  return json({ error: "Method not allowed" }, { status: 405, headers: corsHeaders });
}

/**
 * Storefront AI product matching.
 * POST { quiz_id, shop, answers, maxResults? }
 *
 * The candidate pool is loaded server-side from the quiz record — the
 * client never supplies it. This prevents arbitrary token burn and prompt
 * injection through a client-controlled catalog, and ties every call to a
 * real quiz on a real shop.
 */
export async function action({ request }) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (!rateLimit(`ai-match:${getClientIp(request)}`, 10, 60 * 1000)) {
    return json(
      { error: "Too many requests" },
      { status: 429, headers: { ...corsHeaders, "Retry-After": "60" } }
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, { status: 400, headers: corsHeaders });
  }

  const { quiz_id, shop, answers, maxResults = 4 } = body;

  const parsedQuizId = parseInt(quiz_id, 10);
  if (
    isNaN(parsedQuizId) ||
    typeof shop !== "string" ||
    !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shop)
  ) {
    return json({ error: "quiz_id and shop are required" }, { status: 400, headers: corsHeaders });
  }

  if (!answers || !Array.isArray(answers) || answers.length === 0 || answers.length > MAX_ANSWERS) {
    return json({ error: "answers array is required" }, { status: 400, headers: corsHeaders });
  }

  // Load the quiz and its curated pool from the database
  const quiz = await prisma.quiz.findFirst({
    where: {
      quiz_id: parsedQuizId,
      shop: shop.toLowerCase(),
      is_active: true,
      deleted_at: null,
    },
    select: {
      pool_type: true,
      product_pool: true,
      collection_pool: true,
    },
  });

  if (!quiz) {
    return json({ error: "Quiz not found" }, { status: 404, headers: corsHeaders });
  }

  const poolType = quiz.pool_type === "collections" ? "collections" : "products";
  const pool =
    poolType === "collections" ? quiz.collection_pool : quiz.product_pool;

  if (!pool || !Array.isArray(pool) || pool.length === 0) {
    // Quiz has no curated pool (legacy per-answer quizzes) — nothing to match
    return json({ items: [], poolType }, { headers: corsHeaders });
  }

  const cappedMaxResults = Math.min(Math.max(parseInt(maxResults, 10) || 4, 1), 8);

  const openai = getClaudeClient();

  const answersText = answers
    .map((a) => {
      const q = String(a?.question || "").substring(0, MAX_ANSWER_LENGTH);
      const ans = String(a?.answer || "").substring(0, MAX_ANSWER_LENGTH);
      return `- ${q}: ${ans}`;
    })
    .join("\n");

  const catalogText = pool
    .map((item, i) => {
      const parts = [`[${i}] ${item.title}`];
      if (item.description) parts.push(item.description.substring(0, 200));
      if (item.tags?.length) parts.push(`Tags: ${item.tags.join(", ")}`);
      if (item.price) parts.push(`Price: $${item.price}`);
      return parts.join(" | ");
    })
    .join("\n");

  const itemLabel = poolType === "collections" ? "collections" : "products";

  const prompt = `You are a product recommendation engine. A customer completed a quiz. Based on ALL their answers, select the ${cappedMaxResults} best matching ${itemLabel}.

Customer answers:
${answersText}

Available ${itemLabel}:
${catalogText}

Return ONLY a JSON array of indices (numbers) of the best matches, ordered by relevance.
Example: [2, 0, 5, 3]

Select up to ${cappedMaxResults} ${itemLabel}. Return only the JSON array, nothing else.`;

  try {
    const message = await openai.chat.completions.create({
      model: CLAUDE_MODEL,
      max_completion_tokens: 100,
      messages: [
        {
          role: "system",
          content: `You are a ${itemLabel} recommendation engine. Return only valid JSON arrays of indices.`,
        },
        { role: "user", content: prompt },
      ],
    });

    let jsonStr = message.choices[0].message.content.trim();
    const fenceMatch = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fenceMatch) jsonStr = fenceMatch[1].trim();

    const indices = JSON.parse(jsonStr);
    if (!Array.isArray(indices)) throw new Error("Invalid response format");

    const matched = indices
      .filter((i) => typeof i === "number" && i >= 0 && i < pool.length)
      .slice(0, cappedMaxResults)
      .map((i) => pool[i]);

    return json({ items: matched, poolType }, { headers: corsHeaders });
  } catch (err) {
    console.error("[Product Match] Model error:", err);
    // Fallback: return first N items
    return json(
      { items: pool.slice(0, cappedMaxResults), poolType, fallback: true },
      { headers: corsHeaders }
    );
  }
}
