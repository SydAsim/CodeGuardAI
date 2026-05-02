import "dotenv/config";
import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { fetchRepoFiles, createPullRequest, getOctokit } from "./src/services/githubService.ts";

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  console.log('[Server] Starting with:', {
    hasGithubToken: !!process.env.GH_TOKEN,
    hasGeminiKey: !!process.env.GEMINI_API_KEY
  });

  // Health check
  app.get("/api/health", (req, res) => {
    res.json({ 
      status: "ok", 
      githubTokenSet: !!process.env.GH_TOKEN, 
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
      res.status(error.status || 500).json({ 
        error: error.message, 
        tokenLength: (process.env.GH_TOKEN || "").length,
        tokenPrefix: (process.env.GH_TOKEN || "").substring(0, 10)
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
