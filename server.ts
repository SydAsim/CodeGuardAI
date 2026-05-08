import "dotenv/config";
import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { fetchRepoFiles, createPullRequest, getOctokit } from "./src/services/githubService.ts";
import { GoogleGenerativeAI } from "@google/generative-ai";
import rateLimit from "express-rate-limit";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  const PORT = parseInt(process.env.PORT || "8080", 10);


  // Rate limiter for AI endpoints — 5 scans per IP per 15 minutes
  const aiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 100, // Increased for development/testing to allow multiple fixes and scans
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many scan requests. Please wait 15 minutes before trying again.' },
  });

  // General API rate limiter — 60 requests per minute per IP
  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests. Please slow down.' },
  });

  // Apply general limiter to all /api routes
  app.use('/api/', apiLimiter);

  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ limit: '50mb', extended: true }));

  console.log('[Server] Starting with:', {
    hasGithubToken: !!(process.env.GH_TOKEN || process.env.GITHUB_TOKEN),
    hasGeminiKey: !!process.env.GEMINI_API_KEY
  });

  // Health check
  app.get("/api/health", (req, res) => {
    res.json({ 
      status: "ok", 
      githubTokenSet: !!(process.env.GH_TOKEN || process.env.GITHUB_TOKEN), 
      geminiKeySet: !!process.env.GEMINI_API_KEY 
    });
  });

  // API Route: Verify credentials
  app.get("/api/verify-github", async (req, res) => {
    try {
      const octokit = getOctokit();
      const { data: user, headers } = await octokit.rest.users.getAuthenticated();
      res.json({ status: "success", username: user.login, scopes: headers['x-oauth-scopes'] });
    } catch (error: any) {
      console.error('[Verify GitHub Error]:', error);
      const token = (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "");
      res.status(error.status || 500).json({ 
        error: error.message, 
        tokenLength: token.length,
        tokenPrefix: token.substring(0, 10)
      });
    }
  });

  // API Route: Fetch Files
  app.post("/api/fetch-files", async (req, res) => {
    try {
      const { repoUrl, maxFiles } = req.body;
      console.log(`[Fetch] Incoming request for: ${repoUrl} (maxFiles: ${maxFiles})`);

      if (!repoUrl) {
        return res.status(400).json({ error: "repoUrl is required" });
      }

      // Robust extraction
      let owner = "";
      let repo = "";
      
      try {
        const cleanUrl = repoUrl.trim().replace(/\/$/, "").replace(/\.git$/, "");
        if (cleanUrl.includes("github.com")) {
          // https://github.com/owner/repo/...
          const parts = cleanUrl.split("github.com/")[1].split("/");
          owner = parts[0];
          repo = parts[1];
        } else if (cleanUrl.includes("/")) {
          // owner/repo
          const parts = cleanUrl.split("/");
          owner = parts[parts.length - 2];
          repo = parts[parts.length - 1];
        } else {
          throw new Error("Unrecognized URL format");
        }
      } catch (e) {
        return res.status(400).json({ error: "Could not parse owner or repo from URL. Use 'owner/repo' or full GitHub URL." });
      }

      if (!owner || !repo) {
        return res.status(400).json({ error: "Could not parse owner or repo from URL" });
      }

      console.log(`[Fetch] Parsed: Owner=${owner}, Repo=${repo}`);
      
      const files = await fetchRepoFiles(owner, repo, maxFiles || 30);
      console.log(`[Fetch] Found ${files.length} files`);

      if (files.length === 0) {
        return res.status(404).json({ error: "No relevant files found. Check repo URL and visibility." });
      }

      res.json({ files, owner, repo });
    } catch (error) {
      console.error('[Fetch Error]:', error);
      res.status(500).json({ error: (error as Error).message || "Internal Server Error during file fetch" });
    }
  });

  // API Route: Create PR
  app.post("/api/create-pr", async (req, res) => {
    try {
      console.log('--- PR REQUEST RECEIVED ---');
      let { owner, repo, repoUrl, fixedFiles, vulnerabilities } = req.body;
      
      // Fallback if owner/repo missing but repoUrl present
      if ((!owner || !repo) && repoUrl) {
        const cleanUrl = repoUrl.trim().replace(/\/$/, "").replace(/\.git$/, "");
        if (cleanUrl.includes("github.com")) {
          const parts = cleanUrl.split("github.com/")[1].split("/");
          owner = parts[0];
          repo = parts[1];
        } else if (cleanUrl.includes("/")) {
          const parts = cleanUrl.split("/");
          owner = parts[parts.length - 2];
          repo = parts[parts.length - 1];
        }
      }

      if (!owner || !repo) {
        throw new Error("Owner and repo are required for PR creation");
      }

      console.log(`[PR] Targeting: ${owner}/${repo}`);
      const prUrl = await createPullRequest(owner, repo, fixedFiles, vulnerabilities);
      console.log('PR Created:', prUrl);
      res.json({ prUrl });
    } catch (error) {
      console.error('PR Creation Error:', error);
      res.status(500).json({ error: (error as Error).message });
    }
  });

  // API Route: AI Scan (rate limited)
  app.post("/api/scan", aiLimiter, async (req, res) => {
    try {
      const { files } = req.body;
      if (!files || !Array.isArray(files)) {
        return res.status(400).json({ error: "files array is required" });
      }

      const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY!);
      const model = genAI.getGenerativeModel({ 
        model: "gemini-2.5-flash",
        generationConfig: { responseMimeType: "application/json" }
      });
      const batchSize = 8;
      const batches: any[][] = [];
      for (let i = 0; i < files.length; i += batchSize) {
        batches.push(files.slice(i, i + batchSize));
      }

      const allVulnerabilities: any[] = [];

      for (let i = 0; i < batches.length; i += 2) { // Process only 2 batches at a time
        const group = batches.slice(i, i + 2);
        console.log(`[Scan] Processing batch group ${i/2 + 1}/${Math.ceil(batches.length/2)}...`);
        await Promise.all(group.map(async (batch, idx) => {
          const prompt = `
            You are a Senior Security Auditor for a Fortune 500 tech firm. Analyze the following code files for security vulnerabilities.
            
            Critical Focus:
            1. OWASP Top 10 (SQLi, XSS, SSRF, Deserialization)
            2. Cryptographic failures or weak hashing
            3. Hardcoded secrets/credentials
            4. Insecure Direct Object References (IDOR)
            
            Files:
            ${batch.map((f: any) => `--- FILE: ${f.name} --- \n${f.content}`).join('\n\n')}
            
            Return EXACTLY this JSON structure:
            {
              "vulnerabilities": [
                {
                  "type": "type_of_flaw",
                  "file": "filename",
                  "line": number,
                  "description": "highly professional and technical summary",
                  "risk": "High" | "Medium" | "Low"
                }
              ]
            }
            
            CRITICAL INSTRUCTIONS FOR JSON VALIDITY:
            1. The output MUST be 100% valid, parseable JSON.
            2. ALL strings must properly escape newlines (use \\n) and quotes (use \\").
            3. NEVER use literal newlines or unescaped control characters inside the description string.
          `;
          try {
            const result = await model.generateContent(prompt);
            const response = await result.response;
            let text = response.text() || "";
            // Strip any markdown code blocks Gemini might erroneously add
            text = text.replace(/```[a-z]*\n?/g, '').replace(/```/g, '').trim();
            // Basic sanitization for common unescaped control chars (e.g., literal tabs/newlines that break parsing)
            text = text.replace(/[\u0000-\u0009\u000B-\u001F]/g, " ");
            
            if (!text) return;
            
            try {
              const parsed = JSON.parse(text);
              if (parsed.vulnerabilities) {
                allVulnerabilities.push(...parsed.vulnerabilities);
              }
            } catch (parseError) {
              console.error(`[Scan] JSON parse failed for batch ${i + idx}:`, parseError, "Raw output:", text.substring(0, 150));
              throw new Error("AI returned malformed JSON data. Please retry the scan.");
            }
          } catch (e: any) {
            console.error(`[Scan] Batch ${i + idx} failed with API Error:`, e);
            if (e?.status === 429 || e?.message?.includes("Quota") || e?.message?.includes("429")) {
              throw new Error("API Limit Reached: The Gemini AI free tier quota has been exhausted. Please try again later.");
            }
            throw new Error(`AI Analysis Failed: ${e?.message || 'Unknown error'}`);
          }
        }));
        
        // Add a delay between batch groups to respect the 5 RPM limit
        if (i + 2 < batches.length) {
          console.log(`[Scan] Waiting 12 seconds before next batch group to avoid rate limits...`);
          await sleep(12000); 
        }
      }

      res.json({ vulnerabilities: allVulnerabilities });
    } catch (error) {
      console.error('[Scan Error]:', error);
      res.status(500).json({ error: (error as Error).message || "Scan failed" });
    }
  });

  // API Route: AI Fix (rate limited)
  app.post("/api/fix", aiLimiter, async (req, res) => {
    try {
      const { fileContent, vulnerabilities } = req.body;
      if (!fileContent || !vulnerabilities) {
        return res.status(400).json({ error: "fileContent and vulnerabilities are required" });
      }

      const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY!);
      const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });
      const prompt = `
        Fix these security flaws in the provided code. 
        Vulnerabilities to address:
        ${vulnerabilities.map((v: any, i: number) => `${i + 1}. [Line ${v.line}] ${v.description}`).join('\n')}
        
        File context provided. Ensure the fixes follow industry standards (e.g., parameterized queries, secure secret handling).
        Return ONLY the FULL corrected file content. No conversation, no markdown blocks.
        
        --- ORIGINAL CONTENT ---
        ${fileContent}
      `;

      const result = await model.generateContent(prompt);
      const response = await result.response;
      const fixed = (response.text() || "").replace(/```[a-z]*|```/g, "").trim();
      res.json({ fixed });
    } catch (error) {
      console.error('[Fix Error]:', error);
      res.status(500).json({ error: (error as Error).message || "Fix failed" });
    }
  });

  // Vite middleware for development

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
