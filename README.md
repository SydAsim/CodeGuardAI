# 🛡️ CodeGuard AI

**CodeGuard AI** is an enterprise-grade autonomous security engine that scans GitHub repositories, detects vulnerabilities using neural analysis, and automatically generates secure remediation Pull Requests.

![CodeGuard AI Banner](https://api.studio/build/placeholder_banner.png)

## 🚀 Features

- **Neural Vulnerability Detection:** Uses Gemini 3 Pro/Flash models to understand code context beyond simple pattern matching.
- **Autonomous Remediation:** Automatically suggests and applies fixes for detected security flaws (SQL injection, XSS, insecure headers, etc.).
- **Automatic PR Generation:** Seamlessly creates Pull Requests in your GitHub repositories with detailed remediation notes.
- **Deep Neural Scan:** Multi-pass logical inference engine for detecting complex architectural vulnerabilities.
- **Real-time Security Metrics:** Instant feedback on repository health and complexity reduction.

## 🛠️ Tech Stack

- **Frontend:** React 19, Tailwind CSS 4, Motion (Animations), Lucide Icons.
- **Backend:** Node.js, Express, TSX.
- **AI Engine:** Google Gemini API (@google/genai).
- **Git Operations:** Octokit (GitHub REST API).
- **Build System:** Vite.

## 📋 Prerequisites

Before running CodeGuard AI, you need:

1. **Gemini API Key:** Obtain one from [Google AI Studio](https://aistudio.google.com/).
2. **GitHub Personal Access Token:** A PAT with `repo` scope to read files and create Pull Requests.

## ⚙️ Installation & Setup

1. **Clone the repository:**
   ```bash
   git clone https://github.com/your-username/codeguard-ai.git
   cd codeguard-ai
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Configure Environment Variables:**
   Create a `.env` file in the root directory (using `.env.example` as a template):
   ```env
   GEMINI_API_KEY="your_gemini_api_key"
   GITHUB_TOKEN="your_github_personal_access_token"
   ```

4. **Run the development server:**
   ```bash
   npm run dev
   ```

## 🐳 Docker Deployment

To run CodeGuard AI in a containerized environment:

1. **Build the image:**
   ```bash
   docker build -t codeguard-ai .
   ```

2. **Run the container:**
   ```bash
   docker run -p 3000:3000 \
     -e GEMINI_API_KEY="your_key" \
     -e GITHUB_TOKEN="your_token" \
     codeguard-ai
   ```

## 🔒 Security

CodeGuard AI is designed with privacy in mind. While it uses LLMs to analyze code, snapshots are processed according to Google AI Studio's privacy policy. Ensure your GitHub PAT has the minimum required permissions.

## 📄 License

MIT License - see [LICENSE](LICENSE) for details.
