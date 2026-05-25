type Provider = "gemini" | "openai";
type ResponseStyle = "simple" | "short" | "detailed" | "baby";
type ChatScope = "function" | "general";

type Env = {
	DEFAULT_PROVIDER?: string;
	DEFAULT_GEMINI_MODEL?: string;
	DEFAULT_OPENAI_MODEL?: string;
	GEMINI_API_KEYS?: string;
	OPENAI_API_KEYS?: string;
	ALLOWED_ORIGINS?: string;
	CODE_INSIGHTS_API_TOKEN?: string;
};

type ChatMessage = {
	role: "user" | "assistant";
	content: string;
};

type InsightEntry = {
	qualifiedName?: string;
	signature?: string;
	description?: string;
	behavioralNotes?: string[];
	usage?: Array<{ title?: string; code?: string }>;
};

type ChatRequest = {
	provider?: Provider;
	model?: string;
	responseStyle?: ResponseStyle;
	chatScope?: ChatScope;
	entry?: InsightEntry;
	messages?: ChatMessage[];
};

type TitleRequest = {
	firstMessage?: string;
	provider?: Provider;
	model?: string;
};

type OpenAIResponse = {
	output_text?: string;
	output?: Array<{
		content?: Array<{
			text?: string;
		}>;
	}>;
	error?: {
		message?: string;
	};
};

type GeminiResponse = {
	candidates?: Array<{
		content?: {
			parts?: Array<{
				text?: string;
			}>;
		};
	}>;
	error?: {
		message?: string;
	};
};

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const corsHeaders = getCorsHeaders(request, env);

		if (request.method === "OPTIONS") {
			return new Response(null, { status: 204, headers: corsHeaders });
		}

		try {
			const url = new URL(request.url);

			if (request.method === "GET" && url.pathname === "/health") {
				return json({ ok: true, service: "code-insights-ai-api" }, 200, corsHeaders);
			}

			if (!isAuthorized(request, env)) {
				return json({ error: "Unauthorized." }, 401, corsHeaders);
			}

			if (request.method === "POST" && url.pathname === "/code-insights/v1/chat") {
				const body = await readJson<ChatRequest>(request);
				const provider = resolveProvider(body.provider, env);
				const model = resolveModel(provider, body.model, env);
				const answer = await askProvider(
					provider,
					model,
					env,
					buildSystemPrompt(body.entry, body.responseStyle ?? "simple", body.chatScope ?? "function"),
					normalizeMessages(body.messages)
				);

				return json({ answer, provider, model }, 200, corsHeaders);
			}

			if (request.method === "POST" && url.pathname === "/code-insights/v1/title") {
				const body = await readJson<TitleRequest>(request);
				const firstMessage = String(body.firstMessage ?? "").trim();
				if (!firstMessage) {
					return json({ error: "firstMessage is required." }, 400, corsHeaders);
				}

				const provider = resolveProvider(body.provider, env);
				const model = resolveModel(provider, body.model, env);
				const title = await askProvider(
					provider,
					model,
					env,
					"You create concise chat titles. Return only the title, no quotes, no punctuation at the end.",
					[
						{
							role: "user",
							content: [
								"Create a short chat title for this developer question.",
								"Use 2 to 5 words.",
								"",
								firstMessage
							].join("\n")
						}
					]
				);

				return json({ title: cleanTitle(title, firstMessage), provider, model }, 200, corsHeaders);
			}

			return json({ error: "Not found." }, 404, corsHeaders);
		} catch (error) {
			const message = error instanceof Error ? error.message : "Request failed.";
			return json({ error: message }, 500, corsHeaders);
		}
	}
};

function getCorsHeaders(request: Request, env: Env): HeadersInit {
	const allowed = parseCsv(env.ALLOWED_ORIGINS || "*");
	const origin = request.headers.get("Origin") || "";
	const allowOrigin = allowed.includes("*") || allowed.includes(origin) ? (origin || "*") : allowed[0] || "*";

	return {
		"Access-Control-Allow-Origin": allowOrigin,
		"Access-Control-Allow-Methods": "GET,POST,OPTIONS",
		"Access-Control-Allow-Headers": "Content-Type,Authorization,X-Code-Insights-Version",
		"Access-Control-Max-Age": "86400"
	};
}

function isAuthorized(request: Request, env: Env): boolean {
	if (!env.CODE_INSIGHTS_API_TOKEN) {
		return true;
	}

	const header = request.headers.get("Authorization") ?? "";
	return header === `Bearer ${env.CODE_INSIGHTS_API_TOKEN}`;
}

async function readJson<T>(request: Request): Promise<T> {
	const contentType = request.headers.get("Content-Type") ?? "";
	if (!contentType.includes("application/json")) {
		throw new Error("Content-Type must be application/json.");
	}

	return await request.json() as T;
}

function resolveProvider(provider: Provider | undefined, env: Env): Provider {
	const configured = (provider ?? env.DEFAULT_PROVIDER ?? "gemini").toLowerCase();
	if (configured === "openai" || configured === "gemini") {
		return configured;
	}

	throw new Error('Provider must be "gemini" or "openai".');
}

function resolveModel(provider: Provider, requestedModel: string | undefined, env: Env): string {
	if (requestedModel?.trim()) {
		return requestedModel.trim();
	}

	return provider === "gemini"
		? env.DEFAULT_GEMINI_MODEL || "gemini-2.5-flash"
		: env.DEFAULT_OPENAI_MODEL || "gpt-4.1-mini";
}

function normalizeMessages(messages: ChatRequest["messages"]): ChatMessage[] {
	if (!Array.isArray(messages) || messages.length === 0) {
		throw new Error("messages must include at least one message.");
	}

	return messages.map(message => ({
		role: (message.role === "assistant" ? "assistant" : "user") as ChatMessage["role"],
		content: String(message.content ?? "")
	})).filter(message => message.content.trim());
}

async function askProvider(
	provider: Provider,
	model: string,
	env: Env,
	systemPrompt: string,
	messages: ChatMessage[]
): Promise<string> {
	const keys = provider === "gemini"
		? parseCsv(env.GEMINI_API_KEYS)
		: parseCsv(env.OPENAI_API_KEYS);

	if (!keys.length) {
		throw new Error(provider === "gemini" ? "Missing GEMINI_API_KEYS." : "Missing OPENAI_API_KEYS.");
	}

	let lastError: Error | undefined;
	for (const key of keys) {
		try {
			return provider === "gemini"
				? await askGemini(model, key, systemPrompt, messages)
				: await askOpenAI(model, key, systemPrompt, messages);
		} catch (error) {
			lastError = error instanceof Error ? error : new Error(`${provider} request failed.`);
		}
	}

	throw lastError ?? new Error(`${provider} request failed.`);
}

async function askGemini(
	model: string,
	apiKey: string,
	systemPrompt: string,
	messages: ChatMessage[]
): Promise<string> {
	const response = await fetch(
		`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json"
			},
			body: JSON.stringify({
				systemInstruction: {
					parts: [{ text: systemPrompt }]
				},
				contents: messages.map(message => ({
					role: message.role === "assistant" ? "model" : "user",
					parts: [{ text: message.content }]
				}))
			})
		}
	);

	const data = await response.json() as GeminiResponse;
	if (!response.ok) {
		throw new Error(data.error?.message ?? `Gemini request failed with ${response.status}.`);
	}

	const text = data.candidates?.[0]?.content?.parts?.map(part => part.text).find(Boolean);
	if (!text) {
		throw new Error("Gemini returned no text response.");
	}

	return text;
}

async function askOpenAI(
	model: string,
	apiKey: string,
	systemPrompt: string,
	messages: ChatMessage[]
): Promise<string> {
	const response = await fetch("https://api.openai.com/v1/responses", {
		method: "POST",
		headers: {
			"Authorization": `Bearer ${apiKey}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({
			model,
			input: [
				{ role: "system", content: systemPrompt },
				...messages.map(message => ({
					role: message.role,
					content: message.content
				}))
			]
		})
	});

	const data = await response.json() as OpenAIResponse;
	if (!response.ok) {
		throw new Error(data.error?.message ?? `OpenAI request failed with ${response.status}.`);
	}

	const text = data.output_text ?? data.output
		?.flatMap(item => item.content ?? [])
		.map(content => content.text)
		.find(Boolean);

	if (!text) {
		throw new Error("OpenAI returned no text response.");
	}

	return text;
}

function buildSystemPrompt(entry: InsightEntry | undefined, responseStyle: ResponseStyle, chatScope: ChatScope): string {
	const notes = entry?.behavioralNotes?.map(note => `- ${note}`).join("\n") ?? "- No behavioral notes available.";
	const usage = entry?.usage?.map(item => `${item.title ?? "Usage"}:\n${item.code ?? ""}`).join("\n\n") ?? "No usage example available.";
	const scopeInstruction = chatScope === "general"
		? "Conversation scope: general. Answer the user normally. Use current function context only if clearly relevant."
		: "Conversation scope: current function. Prioritize the selected function context unless the user clearly asks something unrelated.";

	return [
		"You are Code Insights, a concise teaching assistant inside VS Code.",
		"Explain Python/library behavior accurately for learners.",
		"Do not claim to execute code. If behavior depends on runtime values, say so.",
		scopeInstruction,
		getStyleInstruction(responseStyle),
		"Use Markdown naturally: short paragraphs, bullets when useful, **bold** for key terms, tables when comparing things, and fenced code blocks for code.",
		"",
		`Function: ${entry?.qualifiedName ?? "unknown"}`,
		`Signature: ${entry?.signature ?? "unknown"}`,
		`Description: ${entry?.description ?? "No description available."}`,
		"Behavioral notes:",
		notes,
		"Usage:",
		usage
	].join("\n");
}

function getStyleInstruction(responseStyle: ResponseStyle): string {
	if (responseStyle === "short") {
		return "Response style: short. Answer in 1-3 concise sentences unless code is necessary.";
	}

	if (responseStyle === "detailed") {
		return "Response style: detailed. Explain the concept with practical examples and common mistakes.";
	}

	if (responseStyle === "baby") {
		return "Response style: baby. Explain like the user is a child or total beginner, using simple words.";
	}

	return "Response style: simple. Keep the answer clear, practical, and not too long.";
}

function parseCsv(value: string | undefined): string[] {
	return value?.split(",").map(item => item.trim()).filter(Boolean) ?? [];
}

function cleanTitle(title: string, fallback: string): string {
	const compact = title.replace(/^["']|["']$/g, "").replace(/\s+/g, " ").trim();
	if (!compact) {
		return fallback.replace(/\s+/g, " ").trim().slice(0, 48) || "New chat";
	}

	return compact.length > 48 ? `${compact.slice(0, 45)}...` : compact;
}

function json(body: unknown, status: number, headers: HeadersInit): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			...headers,
			"Content-Type": "application/json; charset=utf-8"
		}
	});
}
