import { useEffect, useState, useCallback } from "react";
import { json, redirect } from "@remix-run/node";
import { Form, useActionData, useLoaderData, useNavigate, useNavigation } from "@remix-run/react";
import {
  Page,
  Layout,
  Text,
  Card,
  Button,
  BlockStack,
  InlineStack,
  Badge,
  Toast,
  Frame,
  Icon,
  Divider,
  Box,
  Banner,
  TextField,
  Modal,
  ProgressBar,
} from "@shopify/polaris";
import { ChatIcon } from "@shopify/polaris-icons";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { getAiUsage } from "../utils/ai-usage.server";

export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);

  // Get quiz count for usage display
  const quizCount = await prisma.quiz.count({
    where: {
      shop: session.shop,
      deleted_at: null,
    },
  });

  // Get shop settings including custom CSS
  let shopSettings = await prisma.shopSettings.findUnique({
    where: { shop: session.shop },
  });

  if (!shopSettings) {
    shopSettings = await prisma.shopSettings.create({
      data: {
        shop: session.shop,
        customCss: "",
      },
    });
  }

  const aiUsage = await getAiUsage(session.shop);

  return json({
    shop: session.shop,
    quizCount,
    customCss: shopSettings.customCss || "",
    aiUsage: {
      used: aiUsage.generations_used,
      limit: aiUsage.generation_limit,
    },
  });
};

export const action = async ({ request }) => {
  const formData = await request.formData();
  const _action = formData.get("_action");
  const { session } = await authenticate.admin(request);

  try {
    if (_action === "saveCustomCss") {
      const customCss = formData.get("customCss");

      if (typeof customCss !== "string" || customCss.length > 50000) {
        return json({ error: "Custom CSS is too large (max 50,000 characters)" }, { status: 400 });
      }

      await prisma.shopSettings.upsert({
        where: { shop: session.shop },
        update: { customCss },
        create: {
          shop: session.shop,
          customCss,
        },
      });

      return json({ customCssSaved: true });
    }
  } catch (error) {
    if (error instanceof Response) {
      throw error;
    }
    console.error("Settings action error:", error);
    return json({ error: error.message || "An error occurred" }, { status: 500 });
  }

  return redirect("/app/settings");
};

function openSupportChat() {
  if (typeof window !== "undefined" && window.Tawk_API?.maximize) {
    window.Tawk_API.maximize();
  }
}

export default function SettingsPage() {
  const { quizCount, customCss, aiUsage } = useLoaderData();
  const actionData = useActionData();
  const navigate = useNavigate();
  const navigation = useNavigation();

  const [showCssSavedToast, setShowCssSavedToast] = useState(false);
  const [showErrorBanner, setShowErrorBanner] = useState(false);
  const [showImageModal, setShowImageModal] = useState(false);
  const [customCssValue, setCustomCssValue] = useState(customCss);

  useEffect(() => {
    setCustomCssValue(customCss);
  }, [customCss]);

  useEffect(() => {
    if (actionData?.customCssSaved) {
      setShowCssSavedToast(true);
    }
    if (actionData?.error) {
      setShowErrorBanner(true);
    }
  }, [actionData]);

  const isSubmitting = navigation.state === "submitting";

  const toggleCssSavedToast = useCallback(() => setShowCssSavedToast(false), []);

  const aiUsagePercentage = Math.min((aiUsage.used / aiUsage.limit) * 100, 100);

  return (
    <Frame>
      <Page fullWidth title="Settings">
        <Layout>
          <Layout.Section>
            <BlockStack gap="500">
              {/* Error Banner */}
              {showErrorBanner && actionData?.error && (
                <Banner
                  title="Error"
                  tone="critical"
                  onDismiss={() => setShowErrorBanner(false)}
                >
                  <Text as="p">{actionData.error}</Text>
                </Banner>
              )}

              {/* Plan / Usage Overview */}
              <Card>
                <BlockStack gap="400">
                  <InlineStack align="space-between" blockAlign="center">
                    <InlineStack gap="300" blockAlign="center">
                      <Text as="h2" variant="headingLg">
                        Your Plan
                      </Text>
                      <Badge tone="success" size="large">Free</Badge>
                    </InlineStack>
                    <Box>
                      <Text as="p" variant="heading2xl" alignment="end">
                        $0
                      </Text>
                      <Text as="p" tone="subdued" alignment="end">
                        forever free
                      </Text>
                    </Box>
                  </InlineStack>

                  <Divider />

                  <BlockStack gap="300">
                    <InlineStack align="space-between">
                      <Text as="p" variant="bodyMd">Quizzes created</Text>
                      <Text as="p" variant="bodyMd" fontWeight="semibold">
                        {quizCount}
                      </Text>
                    </InlineStack>
                    <InlineStack align="space-between">
                      <Text as="p" variant="bodyMd">AI quiz generations</Text>
                      <Text as="p" variant="bodyMd" fontWeight="semibold">
                        {aiUsage.used} / {aiUsage.limit}
                      </Text>
                    </InlineStack>
                    <ProgressBar
                      progress={aiUsagePercentage}
                      tone={aiUsagePercentage >= 100 ? "critical" : aiUsagePercentage >= 80 ? "warning" : "primary"}
                      size="small"
                    />
                    {aiUsage.used >= aiUsage.limit ? (
                      <Banner tone="info" title="AI generation limit reached">
                        <BlockStack gap="200">
                          <Text as="p">
                            Contact us via live chat and we'll increase your limit for free.
                          </Text>
                          <InlineStack>
                            <Button onClick={openSupportChat}>Chat with support</Button>
                          </InlineStack>
                        </BlockStack>
                      </Banner>
                    ) : (
                      <Text as="p" variant="bodySm" tone="subdued">
                        Need more AI generations? Contact support via live chat to increase your limit — free.
                      </Text>
                    )}
                  </BlockStack>
                </BlockStack>
              </Card>

              {/* Custom CSS Section */}
              <Card>
                <BlockStack gap="400">
                  <BlockStack gap="200">
                    <Text as="h2" variant="headingLg">
                      Custom CSS Styling
                    </Text>
                    <Text as="p" variant="bodyMd" tone="subdued">
                      Customize the appearance of your quiz widget to match your store's design.
                    </Text>
                  </BlockStack>

                  <Divider />

                  <Form method="post">
                    <input type="hidden" name="_action" value="saveCustomCss" />
                    <BlockStack gap="400">
                      <TextField
                        label="Custom CSS"
                        value={customCssValue}
                        onChange={setCustomCssValue}
                        multiline={8}
                        autoComplete="off"
                        helpText="Add CSS rules to style your quiz widget."
                        name="customCss"
                      />

                      <InlineStack align="end">
                        <Button
                          variant="primary"
                          submit
                          loading={isSubmitting}
                        >
                          Save Custom CSS
                        </Button>
                      </InlineStack>
                    </BlockStack>
                  </Form>

                  <Divider />

                  <BlockStack gap="200">
                    <Text as="h3" variant="headingMd">
                      Available CSS Classes
                    </Text>
                    <Box>
                      <BlockStack gap="100">
                        <Text as="p" variant="bodySm" tone="subdued">
                          • <Text as="span" fontWeight="semibold">.turbo-quiz-widget</Text> - Main quiz wrapper
                        </Text>
                        <Text as="p" variant="bodySm" tone="subdued">
                          • <Text as="span" fontWeight="semibold">.turbo-quiz-question-text</Text> - Question text
                        </Text>
                        <Text as="p" variant="bodySm" tone="subdued">
                          • <Text as="span" fontWeight="semibold">.turbo-quiz-answer-btn</Text> - Answer buttons
                        </Text>
                        <Text as="p" variant="bodySm" tone="subdued">
                          • <Text as="span" fontWeight="semibold">.turbo-quiz-result</Text> - Results section
                        </Text>
                      </BlockStack>
                    </Box>
                  </BlockStack>
                </BlockStack>
              </Card>

              {/* Setup Instructions */}
              <Card>
                <BlockStack gap="400">
                  <Text as="h2" variant="headingLg">
                    How to Add Quiz to Your Store
                  </Text>
                  <Text as="p" variant="bodySm" tone="subdued">
                    Follow these steps to display your quiz on your storefront
                  </Text>

                  <Divider />

                  <BlockStack gap="400">
                    {/* Step 1 */}
                    <BlockStack gap="200">
                      <Box width="fit-content">
                        <Box background="bg-surface-secondary" padding="200" borderRadius="100">
                          <Text as="span" variant="bodySm" fontWeight="semibold">Step 1</Text>
                        </Box>
                      </Box>
                      <Text as="p" variant="bodyMd" fontWeight="semibold">Create a quiz</Text>
                      <Text as="p" variant="bodySm" tone="subdued">
                        Go to the Dashboard and create a quiz with your questions and answers
                      </Text>
                      <InlineStack align="start">
                        <Button onClick={() => navigate("/app")}>Go to Dashboard</Button>
                      </InlineStack>
                    </BlockStack>

                    <Divider />

                    {/* Step 2 */}
                    <BlockStack gap="200">
                      <Box width="fit-content">
                        <Box background="bg-surface-secondary" padding="200" borderRadius="100">
                          <Text as="span" variant="bodySm" fontWeight="semibold">Step 2</Text>
                        </Box>
                      </Box>
                      <Text as="p" variant="bodyMd" fontWeight="semibold">Copy your Quiz ID</Text>
                      <Text as="p" variant="bodySm" tone="subdued">
                        Each quiz has a unique ID shown on the quiz details page.
                      </Text>
                    </BlockStack>

                    <Divider />

                    {/* Step 3 */}
                    <BlockStack gap="200">
                      <Box width="fit-content">
                        <Box background="bg-surface-secondary" padding="200" borderRadius="100">
                          <Text as="span" variant="bodySm" fontWeight="semibold">Step 3</Text>
                        </Box>
                      </Box>
                      <Text as="p" variant="bodyMd" fontWeight="semibold">Add Quiz Widget block to your theme</Text>
                      <Text as="p" variant="bodySm" tone="subdued">
                        Open the Theme Editor and add the "Quiz Widget" app block
                      </Text>
                      <InlineStack align="start">
                        <Button
                          onClick={() => {
                            window.open('https://admin.shopify.com/themes/current/editor', '_top');
                          }}
                          variant="primary"
                        >
                          Open Theme Editor
                        </Button>
                      </InlineStack>
                    </BlockStack>

                    <Divider />

                    {/* Step 4 */}
                    <BlockStack gap="200">
                      <Box width="fit-content">
                        <Box background="bg-surface-secondary" padding="200" borderRadius="100">
                          <Text as="span" variant="bodySm" fontWeight="semibold">Step 4</Text>
                        </Box>
                      </Box>
                      <Text as="p" variant="bodyMd" fontWeight="semibold">Paste the Quiz ID in block settings</Text>
                      <Text as="p" variant="bodySm" tone="subdued">
                        In the Theme Editor, find the Quiz Widget block settings and enter your Quiz ID
                      </Text>
                    </BlockStack>

                    <Divider />

                    {/* Screenshot */}
                    <BlockStack gap="200">
                      <Text as="p" variant="bodyMd" fontWeight="semibold">Visual Guide</Text>
                      <Box background="bg-surface-secondary" padding="400" borderRadius="200">
                        <BlockStack gap="200" inlineAlign="center">
                          <div onClick={() => setShowImageModal(true)} style={{ cursor: "pointer" }}>
                            <img
                              src="/quiz-setup-guide.jpg"
                              alt="Setup instructions - Click to enlarge"
                              style={{
                                width: "100%",
                                maxWidth: "600px",
                                height: "auto",
                                border: "1px solid #e0e0e0",
                                borderRadius: "8px",
                              }}
                            />
                          </div>
                          <Text as="p" variant="bodySm" tone="subdued" alignment="center">
                            Click image to enlarge
                          </Text>
                        </BlockStack>
                      </Box>
                    </BlockStack>
                  </BlockStack>
                </BlockStack>
              </Card>
            </BlockStack>
          </Layout.Section>

          {/* Sidebar */}
          <Layout.Section variant="oneThird">
            <BlockStack gap="400">
              <Card>
                <BlockStack gap="400">
                  <InlineStack gap="200" align="start" blockAlign="start">
                    <Box minWidth="20px">
                      <Icon source={ChatIcon} tone="base" />
                    </Box>
                    <Text as="h3" variant="headingMd">Help & Support</Text>
                  </InlineStack>
                  <Divider />
                  <BlockStack gap="300">
                    <Text as="p" variant="bodyMd">
                      Need help with setup or have questions?
                    </Text>
                    <InlineStack>
                      <Button onClick={openSupportChat}>Chat with us</Button>
                    </InlineStack>
                    <Box paddingBlockStart="200">
                      <BlockStack gap="200">
                        <Text as="p" variant="bodySm" fontWeight="semibold">Contact us:</Text>
                        <Text as="p" variant="bodyLg" fontWeight="bold">info@quizza.app</Text>
                      </BlockStack>
                    </Box>
                  </BlockStack>
                </BlockStack>
              </Card>
            </BlockStack>
          </Layout.Section>
        </Layout>

        {showCssSavedToast && (
          <Toast
            content="Custom CSS saved successfully"
            onDismiss={toggleCssSavedToast}
            duration={4500}
          />
        )}

        <Modal
          open={showImageModal}
          onClose={() => setShowImageModal(false)}
          title="Setup Guide"
          size="large"
        >
          <Modal.Section>
            <img
              src="/quiz-setup-guide.jpg"
              alt="Setup instructions"
              style={{ width: "100%", height: "auto" }}
            />
          </Modal.Section>
        </Modal>
      </Page>
    </Frame>
  );
}
