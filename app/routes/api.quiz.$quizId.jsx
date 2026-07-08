import { json } from "@remix-run/node";
import prisma from "../db.server";
import { unauthenticated } from "../shopify.server";
import { rateLimit, getClientIp } from "../utils/rate-limit.server";

/**
 * Storefront API to fetch quiz data
 * GET /api/quiz/:quizId?shop=store.myshopify.com
 *
 * Public (called by the theme widget), but scoped: the shop parameter must
 * match the quiz owner, so quizzes can't be enumerated across shops.
 *
 * This API enriches stored product/collection data with handles and images
 * for backwards compatibility with data saved before those fields were fetched.
 */

// Helper to fetch product/collection details from Shopify Admin API
async function enrichProductsWithHandles(products, shop, admin) {
  if (!products || products.length === 0) return products;

  // Check if any products are missing handles or images
  const needsEnrichment = products.some(p =>
    !p.handle ||
    (!p.images?.edges?.[0]?.node?.originalSrc && !p.images?.edges?.[0]?.node?.url && !p.images?.[0]?.originalSrc && !p.images?.[0]?.url && !p.image?.originalSrc && !p.image?.url)
  );

  if (!needsEnrichment) return products;

  try {
    const ids = products.map(p => p.id).filter(Boolean);
    if (ids.length === 0) return products;

    const query = `#graphql
      query Nodes($ids: [ID!]!) {
        nodes(ids: $ids) {
          __typename
          ... on Product {
            id
            title
            handle
            images(first: 1) {
              edges {
                node {
                  originalSrc
                  url
                }
              }
            }
            variants(first: 1) {
              edges {
                node {
                  price
                }
              }
            }
          }
        }
      }`;

    const res = await admin.graphql(query, { variables: { ids } });
    const data = await res.json();
    const nodes = data?.data?.nodes?.filter(Boolean) || [];

    // Create a map for quick lookup
    const nodeMap = new Map(nodes.map(n => [n.id, n]));

    // Merge enriched data back into original products
    return products.map(product => {
      const enriched = nodeMap.get(product.id);
      if (!enriched) return product;

      return {
        ...product,
        handle: product.handle || enriched.handle,
        images: product.images?.edges?.[0] ? product.images : enriched.images,
        variants: product.variants?.edges?.[0] ? product.variants : enriched.variants,
      };
    });
  } catch (error) {
    console.error("Error enriching products:", error);
    return products; // Return original data on error
  }
}

async function enrichCollectionsWithHandles(collections, shop, admin) {
  if (!collections || collections.length === 0) return collections;

  // Check if any collections are missing handles or images
  const needsEnrichment = collections.some(c =>
    !c.handle ||
    (!c.image?.originalSrc && !c.image?.url)
  );

  if (!needsEnrichment) return collections;

  try {
    const ids = collections.map(c => c.id).filter(Boolean);
    if (ids.length === 0) return collections;

    const query = `#graphql
      query Nodes($ids: [ID!]!) {
        nodes(ids: $ids) {
          __typename
          ... on Collection {
            id
            title
            handle
            image {
              originalSrc
              url
            }
          }
        }
      }`;

    const res = await admin.graphql(query, { variables: { ids } });
    const data = await res.json();
    const nodes = data?.data?.nodes?.filter(Boolean) || [];

    // Create a map for quick lookup
    const nodeMap = new Map(nodes.map(n => [n.id, n]));

    // Merge enriched data back into original collections
    return collections.map(collection => {
      const enriched = nodeMap.get(collection.id);
      if (!enriched) return collection;

      return {
        ...collection,
        handle: collection.handle || enriched.handle,
        image: collection.image?.originalSrc ? collection.image : enriched.image,
      };
    });
  } catch (error) {
    console.error("Error enriching collections:", error);
    return collections; // Return original data on error
  }
}

export async function loader({ params, request }) {
  const { quizId } = params;
  const url = new URL(request.url);
  const shop = url.searchParams.get("shop");

  if (!rateLimit(`quiz:${getClientIp(request)}`, 60, 60 * 1000)) {
    return json(
      { success: false, error: "Too many requests" },
      {
        status: 429,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Retry-After": "60",
        },
      }
    );
  }

  if (!shop || !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shop)) {
    return json(
      {
        success: false,
        error: "shop parameter is required",
      },
      {
        status: 400,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
        }
      }
    );
  }

  if (!quizId) {
    return json(
      {
        success: false,
        error: "Quiz ID is required",
      },
      {
        status: 400,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
        }
      }
    );
  }

  // Convert quizId to integer
  const parsedQuizId = parseInt(quizId, 10);
  if (isNaN(parsedQuizId)) {
    return json(
      {
        success: false,
        error: "Invalid quiz ID",
      },
      {
        status: 400,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
        }
      }
    );
  }

  try {
    // Fetch quiz with questions and answers
    // Allow both active and draft status for testing
    const quiz = await prisma.quiz.findFirst({
      where: {
        quiz_id: parsedQuizId,
        shop: shop.toLowerCase(),
        is_active: true,
        deleted_at: null,
      },
      include: {
        questions: {
          include: {
            answers: {
              select: {
                answer_id: true,
                answer_text: true,
                action_type: true,
                action_data: true,
                order: true,
              },
              orderBy: {
                order: "asc",
              },
            },
          },
          orderBy: {
            order: "asc",
          },
        },
      },
    });

    if (!quiz) {
      return json(
        {
          success: false,
          error: "Quiz not found",
        },
        {
          status: 404,
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type",
          }
        }
      );
    }

    // Fetch shop settings to get custom CSS
    const shopSettings = await prisma.shopSettings.findUnique({
      where: { shop: quiz.shop },
    });

    // Only set up an Admin API context when some answer actually needs
    // enrichment — with write-back below this becomes a one-time backfill
    // per answer rather than a per-pageview cost
    const anyNeedsEnrichment = quiz.questions.some((question) =>
      question.answers.some((answer) => {
        const products = answer.action_data?.products;
        const collections = answer.action_data?.collections;
        return (
          (Array.isArray(products) && products.some(p =>
            !p.handle ||
            (!p.images?.edges?.[0]?.node?.originalSrc && !p.images?.edges?.[0]?.node?.url && !p.images?.[0]?.originalSrc && !p.images?.[0]?.url && !p.image?.originalSrc && !p.image?.url)
          )) ||
          (Array.isArray(collections) && collections.some(c =>
            !c.handle || (!c.image?.originalSrc && !c.image?.url)
          ))
        );
      })
    );

    let admin = null;
    if (anyNeedsEnrichment) {
      try {
        const { admin: shopifyAdmin } = await unauthenticated.admin(quiz.shop);
        admin = shopifyAdmin;
      } catch (e) {
        console.error("Could not get admin API for enrichment:", e);
      }
    }

    // Enrich answers with product/collection handles and images.
    // Enriched data is written back to the database so the Admin API is
    // only hit once per answer, not on every storefront pageview.
    const enrichedQuestions = await Promise.all(
      quiz.questions.map(async (question) => {
        const enrichedAnswers = await Promise.all(
          question.answers.map(async (answer) => {
            const actionData = answer.action_data;

            // Enrich products if present
            if (actionData?.products && admin) {
              const enrichedProducts = await enrichProductsWithHandles(
                actionData.products,
                quiz.shop,
                admin
              );

              const enrichedActionData = {
                ...actionData,
                products: enrichedProducts,
              };

              if (JSON.stringify(enrichedProducts) !== JSON.stringify(actionData.products)) {
                prisma.answer
                  .update({
                    where: { answer_id: answer.answer_id },
                    data: { action_data: enrichedActionData },
                  })
                  .catch((e) => console.error("Error persisting enriched products:", e));
              }

              return {
                ...answer,
                action_data: enrichedActionData,
              };
            }

            // Enrich collections if present
            if (actionData?.collections && admin) {
              const enrichedCollections = await enrichCollectionsWithHandles(
                actionData.collections,
                quiz.shop,
                admin
              );

              const enrichedActionData = {
                ...actionData,
                collections: enrichedCollections,
              };

              if (JSON.stringify(enrichedCollections) !== JSON.stringify(actionData.collections)) {
                prisma.answer
                  .update({
                    where: { answer_id: answer.answer_id },
                    data: { action_data: enrichedActionData },
                  })
                  .catch((e) => console.error("Error persisting enriched collections:", e));
              }

              return {
                ...answer,
                action_data: enrichedActionData,
              };
            }

            return answer;
          })
        );

        return {
          question_id: question.question_id,
          question_text: question.question_text,
          metafield_key: question.metafield_key,
          order: question.order,
          answers: enrichedAnswers,
        };
      })
    );

    // Format response for storefront
    const formattedQuiz = {
      quiz_id: quiz.quiz_id,
      shop: quiz.shop,
      title: quiz.title,
      description: quiz.description,
      theme_settings: quiz.theme_settings,
      allow_retake: quiz.allow_retake,
      email_capture: quiz.email_capture,
      custom_css: shopSettings?.customCss || null,
      pool_type: quiz.pool_type || null,
      product_pool: quiz.product_pool || null,
      collection_pool: quiz.collection_pool || null,
      questions: enrichedQuestions,
    };

    return json(
      {
        success: true,
        quiz: formattedQuiz,
      },
      {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
          // Quiz definitions change rarely; let browsers/CDNs absorb
          // repeat storefront pageviews instead of the dyno + database
          "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
        }
      }
    );
  } catch (error) {
    console.error("Error fetching quiz:", error);
    return json(
      {
        success: false,
        error: "Failed to fetch quiz",
      },
      {
        status: 500,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
        }
      }
    );
  }
}

// Handle OPTIONS requests for CORS preflight
export async function options() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    }
  });
}
