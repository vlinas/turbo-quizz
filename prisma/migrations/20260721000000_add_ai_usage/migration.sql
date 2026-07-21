-- CreateTable
CREATE TABLE "AiUsage" (
    "id" SERIAL NOT NULL,
    "shop" TEXT NOT NULL,
    "generations_used" INTEGER NOT NULL DEFAULT 0,
    "generation_limit" INTEGER NOT NULL DEFAULT 3,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiUsage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AiUsage_shop_key" ON "AiUsage"("shop");
