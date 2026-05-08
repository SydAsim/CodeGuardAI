/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Octokit } from "octokit";
import "dotenv/config";
import pLimit from "p-limit";

let _octokit: Octokit | null = null;

export function getOctokit() {
  if (!_octokit) {
    const token = (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "").trim();
    console.log(`[GitHubService] Initializing Octokit with token (length: ${token.length}, prefix: ${token.substring(0, 10)}...)`);
    _octokit = new Octokit({
      auth: token,
    });
  }
  return _octokit;
}

export async function fetchRepoFiles(owner: string, repo: string, maxFiles = 30) {
  const octokit = getOctokit();
  const limit = pLimit(10); // Concurrent requests limit
  const foundFiles: { path: string; sha: string }[] = [];
  const fetchedFiles: { name: string; content: string; sha: string }[] = [];

  console.log(`[GitHubService] Starting fetch for ${owner}/${repo} (limit: ${maxFiles})`);

  // 1. Recursive search for files
  async function findFiles(path: string, depth = 0) {
    if (foundFiles.length >= maxFiles || depth > 4) return;

    try {
      const { data: contents } = await octokit.rest.repos.getContent({
        owner,
        repo,
        path,
      });

      if (Array.isArray(contents)) {
        // Find interesting files in this level
        const files = contents.filter(item => 
          item.type === 'file' && 
          /\.(js|ts|jsx|tsx|py|go|php|rb|java|cs|env|json|yml|yaml|txt|html|htm)$/.test(item.name)
        );
        
        for (const f of files) {
          if (foundFiles.length < maxFiles) {
            foundFiles.push({ path: f.path, sha: f.sha });
          }
        }

        // Only dive into directories if we still need more files
        if (foundFiles.length < maxFiles) {
          const dirs = contents.filter(item => 
            item.type === 'dir' && 
            !['node_modules', '.git', 'dist', 'build', 'vendor', 'assets', 'static', 'public'].includes(item.name)
          );
          
          // Limit breadth of search to most "interesting" looking dirs
          const interestingDirs = dirs.filter(d => 
            ['src', 'app', 'api', 'routes', 'controllers', 'services', 'lib', 'middleware', 'auth', 'database', 'models'].includes(d.name.toLowerCase())
          );
          
          // Prioritize interesting dirs, then the rest
          const sortedDirs = [...interestingDirs, ...dirs.filter(d => !interestingDirs.includes(d))];
          
          for (const d of sortedDirs.slice(0, 5)) { // Max 5 subdirs per level to avoid sprawl
            await findFiles(d.path, depth + 1);
            if (foundFiles.length >= maxFiles) break;
          }
        }
      }
    } catch (e) {
      console.error(`[GitHubService] Error exploring ${path}:`, e);
    }
  }

  // 2. Initial scan
  await findFiles("");

  // 3. Parallel fetching of content
  console.log(`[GitHubService] Found ${foundFiles.length} files. Fetching content in parallel...`);
  
  const fetchPromises = foundFiles.map(file => 
    limit(async () => {
      try {
        const { data } = await octokit.rest.repos.getContent({
          owner,
          repo,
          path: file.path,
        });

        if (!Array.isArray(data) && data.type === 'file' && data.content) {
          return {
            name: file.path,
            content: Buffer.from(data.content, 'base64').toString('utf8'),
            sha: data.sha
          };
        }
      } catch (e) {
        console.error(`[GitHubService] Failed to fetch content for ${file.path}:`, e);
      }
      return null;
    })
  );

  const results = await Promise.all(fetchPromises);
  results.forEach(res => {
    if (res) fetchedFiles.push(res);
  });

  console.log(`[GitHubService] Fetch complete. Returning ${fetchedFiles.length} files.`);
  return fetchedFiles;
}

export async function createPullRequest(
  owner: string,
  repo: string,
  fixedFiles: { name: string; content: string; sha: string }[],
  vulnerabilities: any[]
) {
  const octokit = getOctokit();
  
  console.log(`[GitHubService] createPullRequest started for ${owner}/${repo}`);

  // 1. Get repo data to find default branch
  let repoData;
  try {
    const response = await octokit.rest.repos.get({
      owner,
      repo,
    });
    repoData = response.data;
  } catch (error: any) {
    console.error(`[GitHubService] Failed to get repo data for ${owner}/${repo}:`, error);
    if (error.status === 404) {
      throw new Error(`Repository ${owner}/${repo} not found. Ensure it is public or your GH_TOKEN has access.`);
    }
    throw error;
  }
  
  const baseBranch = repoData.default_branch;
  const newBranch = `ai-security-patch-${Date.now()}`;
  console.log(`[GitHubService] Base branch: ${baseBranch}, New branch: ${newBranch}`);

  // 2. Get base branch SHA and tree SHA
  let baseCommitSha;
  try {
    const { data: baseRef } = await octokit.rest.git.getRef({
      owner,
      repo,
      ref: `heads/${baseBranch}`,
    });
    baseCommitSha = baseRef.object.sha;
  } catch (error: any) {
    console.error(`[GitHubService] Failed to get ref for ${baseBranch}:`, error);
    throw new Error(`Could not find branch ${baseBranch}. Ensure the repository has at least one commit.`);
  }

  const { data: baseCommit } = await octokit.rest.git.getCommit({
    owner,
    repo,
    commit_sha: baseCommitSha,
  });
  const baseTreeSha = baseCommit.tree.sha;

  // 3. Create a new tree with the modified files
  const treeItems = fixedFiles.map(file => ({
    path: file.name,
    mode: '100644' as const,
    type: 'blob' as const,
    content: file.content,
  }));

  const { data: newTree } = await octokit.rest.git.createTree({
    owner,
    repo,
    base_tree: baseTreeSha,
    tree: treeItems,
  });

  // 4. Create the commit
  const { data: newCommit } = await octokit.rest.git.createCommit({
    owner,
    repo,
    message: `🛡️ AI Security Patch: Fixed ${vulnerabilities.length} vulnerabilities`,
    tree: newTree.sha,
    parents: [baseCommitSha],
  });

  // 5. Create new branch ref pointing to the new commit
  try {
    await octokit.rest.git.createRef({
      owner,
      repo,
      ref: `refs/heads/${newBranch}`,
      sha: newCommit.sha,
    });
  } catch (error: any) {
    console.error(`[GitHubService] Failed to create ref for ${newBranch}:`, error);
    if (error.status === 403 || error.status === 404) {
      throw new Error(`Permission Denied: Your GH_TOKEN does not have write access to ${owner}/${repo}.`);
    }
    throw error;
  }

  // 6. Create Pull Request
  const filesChanged = new Set(vulnerabilities.map(v => v.file)).size;
  const vulnerabilitiesByFile = vulnerabilities.reduce((acc: any, v) => {
    if (!acc[v.file]) acc[v.file] = [];
    acc[v.file].push(v);
    return acc;
  }, {});

  const body = `
## 🛡️ Sentinel AI Security Patch
This PR automatically addresses security vulnerabilities detected during the latest scan.

### 📊 Summary
- **Vulnerabilities Fixed:** ${vulnerabilities.length}
- **Files Modified:** ${filesChanged}
- **Engine:** Gemini 2.5 Flash / Neural-Patch-v3

### 🛠️ Remediation Details
${Object.entries(vulnerabilitiesByFile).map(([file, vulns]: [string, any]) => `
#### 📄 \`${file}\`
${vulns.map((v: any) => `- **${v.risk} Risk:** ${v.type} (Line ${v.line})
  *   ${v.description}`).join('\n')}
`).join('\n')}

---
*This PR was generated automatically by **Sentinel AI**. Please review the changes for functional correctness before merging.*
  `;

  try {
    const { data: pr } = await octokit.rest.pulls.create({
      owner,
      repo,
      title: `🛡️ AI Security Patch: Fixed ${vulnerabilities.length} vulnerabilities across ${filesChanged} files`,
      head: newBranch,
      base: baseBranch,
      body: body,
    });

    console.log(`[GitHubService] PR Created successfully: ${pr.html_url}`);
    return pr.html_url;
  } catch (error: any) {
    console.error(`[GitHubService] Failed to create Pull Request:`, error);
    throw new Error(`Failed to create Pull Request: ${error.message}`);
  }
}
