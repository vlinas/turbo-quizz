import prisma from "../db.server";

/**
 * Get (or create) the AI usage record for a shop.
 * generation_limit defaults to 3 and can be raised manually via DB
 * for shops that contact support.
 */
export async function getAiUsage(shop) {
  return prisma.aiUsage.upsert({
    where: { shop },
    update: {},
    create: { shop },
  });
}

export async function incrementAiUsage(shop) {
  return prisma.aiUsage.update({
    where: { shop },
    data: { generations_used: { increment: 1 } },
  });
}
