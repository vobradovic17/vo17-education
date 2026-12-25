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

const chess = require('./chess.js');
const quiz = require('./quiz.js');
const contact = require('./contact.js');

// picks the next move for the chess game, see chess.js
app.post('/chess', chess);
// generates a quiz question, see quiz.js
app.get('/quiz', quiz);
// saves contact form messages, see contact.js
app.post('/contact', contact);

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Server running on port ${port}`));