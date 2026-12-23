const express = require('express');
const app = express();
// nginx runs on the same machine: take the visitor's address from X-Forwarded-For
app.set('trust proxy', 'loopback');
app.use(express.json());

const path = require('path');
app.use(express.static(path.join(__dirname, 'public')));

const cors = require('cors');
app.use(cors());

const dotenv = require('dotenv');
dotenv.config();

const history = require('./history.js');
const geography = require('./geography.js');
const _ = require('lodash');
const chess = require('./chess.js');

// picks the next move for the chess game, see chess.js
app.post('/chess', chess);

app.get('/quiz', (req, res) => {
	let { type, question, questionstotal } = req.query;

	// parameter validation
	if (!(type == 'history' || type == 'geography')) {
		return res.status(400).json({status: 400, message: "Invalid query parameters"})
	}
	if (!(Number(question) > 0 && Number(question) <= 10)) {
		return res.status(400).json({status: 400, message: "Invalid query parameters"})
	}
	if (!(Number(questionstotal) > 0 && Number(questionstotal) <= 10)) {
		return res.status(400).json({status: 400, message: "Invalid query parameters"})
	}
	if (Number(question) > Number(questionstotal)) {
		return res.status(400).json({status: 400, message: "Invalid query parameters"})
	}

	let theme;

	let inputData = (type == 'history') ? history : geography;

	// divide themes into chunks based on number of questions
	let chunkSize = Math.floor(inputData.themes.length / questionstotal);

	let chunks = _.chunk(inputData.themes, chunkSize)

	if (inputData.themes.length > chunkSize * questionstotal) {
		chunks[questionstotal - 1] = _.concat(chunks[questionstotal - 1], chunks[questionstotal])
		chunks.pop();
	}

	let selectedChunk = chunks[question - 1];
	
	theme = selectedChunk[_.random(0, selectedChunk.length - 1)]

	// prompt text
	const prompt = `You are a school teacher. Create a 10 question ${type} quiz about ${theme}. For each question give 1 correct answer and 3 possible but wrong answers.`

	// prompt validation before sending API request
	if (!(prompt && type && theme)) {
		return res.status(400).json({status: 400, message: "Invalid request"})
	}

	const MAX_ATTEMPTS = 3;

	// JSON schemas for OpenAI structured outputs (strict mode: object root, all fields required, no extra fields)
	const ANSWER_SCHEMA = {
		type: "object",
		properties: { correct: { type: "boolean" }, answer: { type: "string" } },
		required: ["correct", "answer"],
		additionalProperties: false
	};
	const QUIZ_SCHEMA = {
		type: "object",
		properties: {
			questions: {
				type: "array",
				items: {
					type: "object",
					properties: { question: { type: "string" }, answers: { type: "array", items: ANSWER_SCHEMA } },
					required: ["question", "answers"],
					additionalProperties: false
				}
			}
		},
		required: ["questions"],
		additionalProperties: false
	};
	const SOLUTION_SCHEMA = {
		type: "object",
		properties: {
			question: { type: "string" },
			longAnswer: { type: "string" },
			possibleAnswers: { type: "array", items: ANSWER_SCHEMA }
		},
		required: ["question", "longAnswer", "possibleAnswers"],
		additionalProperties: false
	};

	function sendPrompt(prompt, type, theme, attempt = 1) {
		console.log("sendPrompt!!!", `attempt ${attempt}/${MAX_ATTEMPTS}`)

		// errors usually come from malformed JSON in the API response, so retry a few times, then give up
		function retryOrFail(error) {
			console.log(`error!!! attempt ${attempt}/${MAX_ATTEMPTS} failed`, error);
			if (attempt < MAX_ATTEMPTS) {
				return sendPrompt(prompt, type, theme, attempt + 1)
			}
			if (!res.headersSent) {
				res.status(502).json({status: 502, message: "Could not generate quiz question. Try again later."})
			}
		}

		// send prompt to openAI
		fetch('https://api.openai.com/v1/responses', {
			method: 'POST',
			headers: {
				'Content-type': 'application/json',
				'Authorization': `Bearer ${process.env.OPENAI_KEY}`
			},
			body: JSON.stringify({
				"model": "gpt-6-luna",
				"reasoning": { "effort": "none" },
				"temperature": 0,
				"input": prompt,
				"text": { "format": { "type": "json_schema", "name": "quiz", "strict": true, "schema": QUIZ_SCHEMA } }
			})
		}).then((response) => {
			return response.json()
		}).then((data) => {
			let output = JSON.parse(data.output[0].content[0].text).questions;
			
			// randomly select one question
			let question = output[_.random(0, questionstotal - 1)]

			let correctAnswer = question.answers.filter((answer) => {
				return answer.correct
			}).map((answer) => {
				return answer.answer
			})

			let wrongAnswers = question.answers.filter((answer) => {
				return !answer.correct
			}).map((answer) => {
				return answer.answer
			})
			
			let allAnswers = [...correctAnswer, ...wrongAnswers].join(", ")

			// send another request for solution to question picked
			fetch('https://api.openai.com/v1/responses', {
				method: 'POST',
				headers: {
					'Content-type': 'application/json',
					'Authorization': `Bearer ${process.env.OPENAI_KEY}`
				},
				body: JSON.stringify({
					"model": "gpt-6-luna",
					"reasoning": { "effort": "none" },
					"temperature": 0,
					"input": `On the theme of: '${theme}'. Question is: '${question.question}'. I have 4 possible answers of which one is true and the other three are false. Possible answers are: '${allAnswers}'. Give me the long answer to a question in one long paragraph length. After giving the long answer, review and edit possible answers for correctness.`,
					"text": { "format": { "type": "json_schema", "name": "solution", "strict": true, "schema": SOLUTION_SCHEMA } }
				})
			}).then((response) => {
				return response.json()
			}).then((data) => {
				let output = JSON.parse(data.output[0].content[0].text);
				console.log("output", output);

				// return data
				res.json({
					results: [
						{
							subject: type,
							theme: theme,
							question: question.question,
							answers: _.shuffle(output.possibleAnswers),
							solution: output.longAnswer,
						},
        			],
				});
			}).catch(retryOrFail)
		}).catch(retryOrFail)
	
	}

// send prompt to openAI API
sendPrompt(prompt, type, theme)

});

// contact form: appends each message as one JSON line to messages.jsonl
const fs = require('fs');
const MESSAGES_FILE = path.join(__dirname, 'messages.jsonl');
const contactHits = new Map(); // ip -> [timestamps]
const CONTACT_LIMIT = 5;
const CONTACT_WINDOW_MS = 60 * 60 * 1000;

app.post('/contact', async (req, res) => {
	const { name, email, message, website } = req.body || {};

	// honeypot: pretend success for bots
	if (website) return res.json({ status: 200 });

	if (typeof name !== 'string' || typeof email !== 'string' || typeof message !== 'string' ||
		!name.trim() || !message.trim() ||
		name.length > 100 || email.length > 200 || message.length > 5000 ||
		!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
		return res.status(400).json({ status: 400, message: "Invalid form data" });
	}

	// simple in-memory rate limit per IP
	const now = Date.now();
	const hits = (contactHits.get(req.ip) || []).filter((t) => now - t < CONTACT_WINDOW_MS);
	if (hits.length >= CONTACT_LIMIT) {
		return res.status(429).json({ status: 429, message: "Too many messages. Try again later." });
	}
	hits.push(now);
	contactHits.set(req.ip, hits);

	try {
		const entry = {
			receivedAt: new Date().toISOString(),
			name: name.trim(),
			email: email.trim(),
			message: message.trim()
		};
		await fs.promises.appendFile(MESSAGES_FILE, JSON.stringify(entry) + '\n');
		res.json({ status: 200 });
	} catch (error) {
		console.log("contact form error", error);
		res.status(500).json({ status: 500, message: "Could not save message" });
	}
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Server running on port ${port}`));