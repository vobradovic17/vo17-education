// POST /chess: asks OpenAI to pick the AI's move for the chess game. The prompt is built here,
// so the endpoint only ever asks for a chess move.

const OPENAI_TIMEOUT_MS = 60_000;
// the model and reasoning effort behind each opponent the game offers
const OPPONENTS = {
	gimli: { model: "gpt-6-luna", effort: "medium" },
	legolas: { model: "gpt-6.2-sol", effort: "medium" },
	gandalf: { model: "gpt-6.3-astra", effort: "medium" }
};
const LIMIT = 200;
const WINDOW_MS = 60 * 60 * 1000;

const UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const FEN = /^[pnbrqkPNBRQK1-8/]{15,71} [wb] (-|[KQkq]{1,4}) (-|[a-h][36]) \d{1,4} \d{1,4}$/;
const NOTATION = /^[a-hNBRQKOx0-8=+#-]{2,10}$/;

const isListOf = (value, pattern, max) =>
	Array.isArray(value) &&
	value.length <= max &&
	value.every((item) => typeof item === "string" && pattern.test(item));

// simple in-memory rate limit per IP
const hitsByIp = new Map(); // ip -> [timestamps]

function isRateLimited(ip) {
	const now = Date.now();
	const hits = (hitsByIp.get(ip) || []).filter((t) => now - t < WINDOW_MS);
	const limited = hits.length >= LIMIT;
	if (!limited) hits.push(now);
	hitsByIp.set(ip, hits);
	return limited;
}

// forget visitors with no requests left in the window
setInterval(() => {
	const now = Date.now();
	for (const [ip, hits] of hitsByIp) {
		if (now - hits[hits.length - 1] >= WINDOW_MS) hitsByIp.delete(ip);
	}
}, WINDOW_MS).unref();

async function askOpenAI({ fen, history, legalMoves, opponent }, signal) {
	const { model, effort } = OPPONENTS[opponent];
	const baseUrl = process.env.OPENAI_BASE_URL || "https://api.openai.com/v1";

	// the side to move in the FEN is the side the AI plays
	const color = fen.split(" ")[1] === "w" ? "White" : "Black";

	const response = await fetch(`${baseUrl}/responses`, {
		method: "POST",
		headers: {
			"Content-type": "application/json",
			"Authorization": `Bearer ${process.env.OPENAI_KEY}`
		},
		body: JSON.stringify({
			model,
			reasoning: { effort },
			input: [
				{
					role: "system",
					content: `You are playing ${color} in a game of chess. For every move so far in the game you can find chess position in FEN (Forsyth–Edwards Notation), list of moves so far in the game and list of legal next moves. Choose the best next move from the list of legal moves (UCI notation).`
				},
				{
					role: "user",
					content: [
						`Position (FEN): ${fen}`,
						`Moves so far: ${history.join(" ") || "none"}`,
						`Legal moves: ${legalMoves.join(" ")}`
					].join("\n")
				}
			],
			// the enum means the model cannot answer with an illegal move
			text: {
				format: {
					type: "json_schema",
					name: "chess_move",
					strict: true,
					schema: {
						type: "object",
						properties: { move: { type: "string", enum: legalMoves } },
						required: ["move"],
						additionalProperties: false
					}
				}
			}
		}),
		signal
	});

	const data = await response.json().catch(() => null);
	if (!response.ok) {
		console.log("chess: OpenAI error", response.status, opponent, model, data?.error?.message);
		throw new Error(`OpenAI request failed (${response.status})`);
	}
	if (data?.status !== "completed") {
		throw new Error(`OpenAI response ${data?.status ?? "unreadable"}: ${data?.incomplete_details?.reason ?? data?.error?.message ?? "no details"}`);
	}

	const content = data.output
		.filter((item) => item.type === "message")
		.flatMap((item) => item.content);
	if (content.some((part) => part.type === "refusal")) {
		throw new Error("OpenAI refused to choose a move");
	}

	const text = content
		.filter((part) => part.type === "output_text")
		.map((part) => part.text)
		.join("");
	const { move } = JSON.parse(text);
	if (!legalMoves.includes(move)) throw new Error("OpenAI returned an illegal move");
	return move;
}

module.exports = async function chess(req, res) {
	const fail = (status, message) => res.status(status).json({ status, message });
	// app versions without the opponent setting send none
	const { fen, history, legalMoves, opponent = "gimli" } = req.body || {};

	if (typeof fen !== "string" || !FEN.test(fen) ||
		!isListOf(history, NOTATION, 2000) ||
		!isListOf(legalMoves, UCI, 256) || legalMoves.length === 0 ||
		!Object.hasOwn(OPPONENTS, opponent)) {
		return fail(400, "Invalid game state");
	}
	if (isRateLimited(req.ip)) {
		return fail(429, "Too many moves. Try again later.");
	}

	// stop the OpenAI request if the browser gives up (reset, reload)
	const disconnected = new AbortController();
	res.on("close", () => disconnected.abort());

	try {
		const signal = AbortSignal.any([disconnected.signal, AbortSignal.timeout(OPENAI_TIMEOUT_MS)]);
		res.json({ move: await askOpenAI({ fen, history, legalMoves, opponent }, signal) });
	} catch (error) {
		if (disconnected.signal.aborted) return;
		console.log("chess error", error.message);
		fail(502, error.name === "TimeoutError" ? "OpenAI took too long to answer" : error.message);
	}
};
