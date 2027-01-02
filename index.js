// index.js
require("dotenv").config();
const express = require("express");
const cors = require("cors");
const connectDB = require("./db");

const app = express();

// ─── Middleware ───────────────────────────────
app.use(cors());
app.use(express.json()); // Parse JSON bodies

// ─── Connect Database ─────────────────────────
connectDB();

// ─── Routes ───────────────────────────────────
app.get("/", (req, res) => {
  res.json({ message: "🚀 API is running..." });
});

// Health check endpoint
app.get("/api/health", (req, res) => {
  res.json({
    status: "OK",
    timestamp: new Date().toISOString(),
  });
});

// ─── Start Server ─────────────────────────────
const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
});