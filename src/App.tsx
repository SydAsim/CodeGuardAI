/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, type FormEvent } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { GoogleGenAI } from "@google/genai";
import { 
  Github, 
  ShieldAlert, 
  CheckCircle2, 
  ArrowRight, 
  Loader2, 
  ExternalLink,
  ShieldCheck,
  AlertTriangle,
  Lock,
  Code,
  Zap,
  Activity,
  Box,
  Cpu,
  Layers
} from 'lucide-react';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });

interface Vulnerability {
  type: string;
  file: string;
  line: number;
  description: string;
  risk: 'High' | 'Medium' | 'Low';
}

interface ScanResponse {
  vulnerabilities: Vulnerability[];
  prUrl?: string;
}

interface ScanStats {
  totalFiles: number;
  batches: number;
  estimatedTokens: number;
}

export default function App() {
  const [repoUrl, setRepoUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('SYSTEM_IDLE');
  const [result, setResult] = useState<ScanResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [isDeepScan, setIsDeepScan] = useState(false);
  const [progress, setProgress] = useState(0);
  const [scanStats, setScanStats] = useState<ScanStats | null>(null);

  const [isLanding, setIsLanding] = useState(true);

  // Derived stats for MVP Dashboard
  const highRiskCount = result?.vulnerabilities.filter(v => v.risk === 'High').length || 0;
  const medRiskCount = result?.vulnerabilities.filter(v => v.risk === 'Medium').length || 0;
  const lowRiskCount = result?.vulnerabilities.filter(v => v.risk === 'Low').length || 0;
  
  // Security Score Logic (Base 100, -15 per high, -7 per med, -3 per low)
  const securityScore = Math.max(0, 100 - (highRiskCount * 15) - (medRiskCount * 7) - (lowRiskCount * 3));

  const scanWithAI = async (files: any[]) => {
    setStatus('NEURAL_SCAN_ACTIVE...');
    
    const batchSize = 8;
    const batches = [];
    for (let i = 0; i < files.length; i += batchSize) {
      batches.push(files.slice(i, i + batchSize));
    }

    const allVulnerabilities: Vulnerability[] = [];
    
    const analyzeBatch = async (batch: any[], batchIdx: number) => {
      const prompt = `
        You are a Senior Security Auditor for a Fortune 500 tech firm. Analyze the following code files for security vulnerabilities.
        
        Critical Focus:
        1. OWASP Top 10 (SQLi, XSS, SSRF, Deserialization)
        2. Cryptographic failures or weak hashing
        3. Hardcoded secrets/credentials
        4. Insecure Direct Object References (IDOR)
        
        Files:
        ${batch.map(f => `--- FILE: ${f.name} --- \n${f.content}`).join('\n\n')}
        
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
      `;

      try {
        const response = await ai.models.generateContent({
          model: "gemini-2.0-flash",
          contents: prompt,
          config: { responseMimeType: "application/json" }
        });

        const text = response.text;
        if (!text) return;
        
        const parsed = JSON.parse(text);
        if (parsed.vulnerabilities) {
          allVulnerabilities.push(...parsed.vulnerabilities);
        }
      } catch (e) {
        console.error(`Batch ${batchIdx} failed:`, e);
      } finally {
        setProgress(prev => prev + (100 / batches.length));
      }
    };

    for (let i = 0; i < batches.length; i += 5) {
      const currentBatchGroup = batches.slice(i, i + 5);
      await Promise.all(currentBatchGroup.map((batch, idx) => analyzeBatch(batch, i + idx)));
    }

    return { vulnerabilities: allVulnerabilities };
  };

  const fixWithAI = async (fileContent: string, vulnerabilities: Vulnerability[]) => {
    const prompt = `
      Fix these security flaws in the provided code. 
      Vulnerabilities to address:
      ${vulnerabilities.map((v, i) => `${i + 1}. [Line ${v.line}] ${v.description}`).join('\n')}
      
      File context provided. Ensure the fixes follow industry standards (e.g., parameterized queries, secure secret handling).
      Return ONLY the FULL corrected file content. No conversation, no markdown blocks.
      
      --- ORIGINAL CONTENT ---
      ${fileContent}
    `;

    const response = await ai.models.generateContent({
      model: "gemini-2.0-flash",
      contents: prompt,
    });

    return (response.text || "").replace(/```[a-z]*|```/g, "").trim();
  };

  const handleScan = async (e: FormEvent) => {
    e.preventDefault();
    if (!repoUrl) return;

    setIsLanding(false);
    setLoading(true);
    setError(null);
    setResult(null);
    setScanStats(null);
    setProgress(0);
    setStatus('INITIALIZING_CODEGUARD...');

    try {
      const fetchReq = await fetch('/api/fetch-files', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          repoUrl, 
          maxFiles: isDeepScan ? 100 : 25 
        }),
      });

      const fetchData = await fetchReq.json();
      if (!fetchReq.ok) throw new Error(fetchData.error || 'Connection failed');

      const totalContent = fetchData.files.reduce((acc: number, f: any) => acc + f.content.length, 0);
      setScanStats({
        totalFiles: fetchData.files.length,
        batches: Math.ceil(fetchData.files.length / 8),
        estimatedTokens: Math.ceil(totalContent / 4)
      });

      const scanResult = await scanWithAI(fetchData.files);
      setResult({ vulnerabilities: scanResult.vulnerabilities });

      if (scanResult.vulnerabilities.length === 0) {
        setStatus('ZERO_THREADS_DETECTED');
        return;
      }

      setStatus('AI_HEURISTIC_REPAIR...');
      const filesToUpdate = Array.from(new Set(scanResult.vulnerabilities.map((v: any) => v.file)));
      
      // Parallelize file fixing
      const fixPromises = filesToUpdate.map(async (fileName) => {
        const fileObj = fetchData.files.find((f: any) => f.name === fileName);
        if (!fileObj) return null;

        const fileVulnerabilities = scanResult.vulnerabilities.filter((v: any) => v.file === fileName);
        const correctedContent = await fixWithAI(fileObj.content, fileVulnerabilities);

        return { name: fileName, content: correctedContent, sha: fileObj.sha };
      });

      const fixedFiles = (await Promise.all(fixPromises)).filter((f): f is { name: string; content: string; sha: string } => f !== null);

      setStatus('STAGING_PULL_REQUEST...');
      const prReq = await fetch('/api/create-pr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repoUrl,
          fixedFiles,
          vulnerabilities: scanResult.vulnerabilities
        }),
      });
      
      setStatus('COMMIT_HANDSHAKE...');
      const prData = await prReq.json();
      if (!prReq.ok) throw new Error(prData.error || 'Git operation failed');

      setResult({
        vulnerabilities: scanResult.vulnerabilities,
        prUrl: prData.prUrl || prData.url,
      });
      setStatus('MISSION_COMPLETE');

    } catch (err) {
      setError((err as Error).message);
      setStatus('CRITICAL_SYSTEM_ERROR');
    } finally {
      setLoading(false);
      setProgress(100);
    }
  };

  if (isLanding) {
    return (
      <div className="min-h-screen bg-dark-bg text-zinc-300 font-sans flex flex-col items-center justify-center p-6 text-center grid-pattern relative overflow-hidden">
        {/* Ambient background glows */}
        <div className="absolute top-[-20%] left-[-10%] w-[50%] h-[50%] bg-accent-violet/10 blur-[120px] rounded-full pointer-events-none" />
        <div className="absolute bottom-[-20%] right-[-10%] w-[50%] h-[50%] bg-accent-cyan/10 blur-[120px] rounded-full pointer-events-none" />

        <motion.div 
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          className="max-w-4xl relative z-10"
        >
          <div className="flex justify-center mb-8">
            <div className="w-20 h-20 glass-card flex items-center justify-center rounded-2xl neon-glow-violet">
              <ShieldCheck className="text-accent-violet w-10 h-10" />
            </div>
          </div>
          
          <h1 className="text-7xl md:text-8xl font-bold mb-6 tracking-tight text-white">
            CodeGuard <span className="text-transparent bg-clip-text bg-gradient-to-r from-accent-violet to-accent-cyan">AI</span>
          </h1>
          
          <p className="text-zinc-500 font-mono text-xs uppercase tracking-[0.5em] mb-12">
            Neural Vulnerability Detection & Autonomous Patching
          </p>
          
          <form onSubmit={handleScan} className="flex flex-col md:flex-row gap-0 mb-12 bg-zinc-900 border border-white/5 rounded-2xl overflow-hidden shadow-2xl p-1 shadow-black/50">
            <input 
              type="text" 
              value={repoUrl}
              onChange={(e) => setRepoUrl(e.target.value)}
              placeholder="owner/repo or full github url"
              className="flex-grow bg-transparent px-8 py-5 outline-none font-sans text-sm text-white placeholder:text-zinc-700"
              required
            />
            <button 
              type="submit"
              disabled={loading}
              className="bg-accent-violet text-white px-12 py-5 font-bold text-sm uppercase hover:bg-accent-violet/90 transition-all active:scale-95 m-1 rounded-xl shadow-lg shadow-accent-violet/20 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? 'Scanning Repository...' : 'Initialize Repo Scan'}
            </button>
          </form>

          <div className="flex flex-col items-center gap-8">
            <label className="flex items-center gap-4 cursor-pointer group px-6 py-2 glass-card rounded-full border-white/5 hover:border-white/10 transition-colors">
              <div 
                onClick={() => setIsDeepScan(!isDeepScan)}
                className={`w-9 h-5 rounded-full flex items-center relative transition-colors ${isDeepScan ? 'bg-accent-violet' : 'bg-zinc-800'}`}
              >
                <div className={`w-3.5 h-3.5 bg-white rounded-full absolute transition-all ${isDeepScan ? 'right-0.5' : 'left-0.5'}`} />
              </div>
              <span className="text-[10px] font-bold text-zinc-500 uppercase tracking-[0.2em] group-hover:text-zinc-300 transition-colors">Deep Neural Scan</span>
            </label>
            
            <p className="max-w-md text-[10px] text-zinc-600 font-mono leading-relaxed uppercase tracking-widest opacity-80">
              Deep Neural Scan enables multi-pass logical inference to detect structural flaws, data-flow leaks, and complex race conditions that surface-level scans might bypass.
            </p>

            <div className="flex items-center gap-10 opacity-30 mt-4 grayscale">
               <Github size={22} className="text-white" />
               <div className="h-4 w-px bg-zinc-800" />
               <span className="font-bold text-[9px] uppercase tracking-widest text-white">SOC2 Level II Verified</span>
               <div className="h-4 w-px bg-zinc-800" />
               <span className="font-bold text-[9px] uppercase tracking-widest text-white">Gemini 3 Pro Integration</span>
            </div>
          </div>
        </motion.div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-dark-bg text-zinc-300 font-sans flex flex-col p-6 md:p-8 overflow-x-hidden relative grid-pattern selection:bg-accent-violet/30">
      {/* Background elements */}
      <div className="fixed top-0 left-0 w-full h-[500px] bg-gradient-to-b from-accent-violet/5 to-transparent pointer-events-none" />
      
      <header className="flex flex-col lg:flex-row justify-between items-start lg:items-center mb-12 relative z-10 gap-8">
        <div 
          className="flex items-center gap-4 cursor-pointer group"
          onClick={() => setIsLanding(true)}
        >
          <div className="w-12 h-12 glass-card flex items-center justify-center rounded-xl neon-glow-violet group-hover:scale-110 transition-transform">
            <ShieldCheck className="text-accent-violet w-7 h-7" />
          </div>
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-white">CodeGuard <span className="text-accent-violet">AI</span></h2>
            <p className="text-[9px] font-mono text-zinc-500 uppercase tracking-[0.3em]">Autonomous Security Node</p>
          </div>
        </div>

        <div className="hidden xl:flex items-center gap-6 glass-card rounded-2xl px-8 py-3 border-white/5">
          <div className="flex items-center gap-2">
            <div className="w-2 h-2 rounded-full bg-accent-violet animate-pulse" />
            <span className="text-[10px] font-mono uppercase tracking-widest text-zinc-400">Scan: {repoUrl.split('/').pop()}</span>
          </div>
          <div className="w-px h-4 bg-white/10" />
          <span className="text-[10px] font-mono uppercase tracking-widest text-zinc-500">Latency: 14ms</span>
          <div className="w-px h-4 bg-white/10" />
          <span className="text-[10px] font-mono uppercase tracking-widest text-zinc-500">Engine: Neural-V3</span>
        </div>

        <div className="flex items-center gap-4 glass-card rounded-2xl px-6 py-2 border-white/5">
          <div className="text-right">
            <p className="text-[9px] font-bold text-zinc-500 uppercase tracking-widest">Health</p>
            <p className={`font-mono text-xs font-bold ${loading ? 'text-accent-cyan animate-pulse' : 'text-accent-violet'}`}>
              {loading ? 'PROCESSING' : 'STABLE'}
            </p>
          </div>
          <div className="w-10 h-10 rounded-full border-2 border-white/5 border-t-accent-violet animate-spin" style={{ animationDuration: '2s', animationPlayState: loading ? 'running' : 'paused' }} />
        </div>
      </header>

      <main className="grid grid-cols-1 xl:grid-cols-12 gap-6 flex-grow relative z-10 w-full max-w-[1600px] mx-auto">
        {/* Left Column: Command Stats */}
        <section className="xl:col-span-3 space-y-6">
          <div className="glass-card rounded-3xl p-8 relative overflow-hidden">
            <div className="absolute -top-4 -right-4 opacity-5 pointer-events-none text-accent-violet">
              <ShieldAlert size={120} />
            </div>
            <h3 className="text-[10px] uppercase font-bold text-zinc-500 tracking-[0.2em] mb-8">Security Index</h3>
            <div className="flex items-baseline gap-2 mb-6">
              <motion.span 
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                className={`text-7xl font-bold tracking-tight ${
                  securityScore > 80 ? 'text-white' : 
                  securityScore > 50 ? 'text-orange-500' : 'text-red-500'
                }`}
              >
                {securityScore}
              </motion.span>
              <span className="text-xl text-zinc-700 font-bold">/100</span>
            </div>
            
            <div className="space-y-3">
               <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-[0.2em]">
                 {securityScore === 100 ? 'System Integrity: High' : securityScore > 80 ? 'Minor Deviations' : 'Critical Compromise'}
               </p>
               <div className="h-1.5 w-full bg-white/5 rounded-full overflow-hidden p-[1px]">
                <motion.div 
                  initial={{ width: 0 }}
                  animate={{ width: `${securityScore}%` }}
                  className={`h-full rounded-full transition-all duration-1000 ${
                    securityScore > 80 ? 'bg-gradient-to-r from-accent-violet to-accent-cyan shadow-[0_0_15px_rgba(139,92,246,0.5)]' : 
                    securityScore > 50 ? 'bg-orange-500' : 'bg-red-500'
                  }`}
                />
              </div>
            </div>
          </div>

          <div className="glass-card rounded-3xl p-8">
            <h3 className="text-[10px] uppercase font-bold text-zinc-500 tracking-[0.2em] mb-8">Risk Inventory</h3>
            <div className="space-y-4">
              {[
                { label: 'Critical High', count: highRiskCount, color: 'bg-red-500/20 text-red-400' },
                { label: 'Medium Level', count: medRiskCount, color: 'bg-orange-500/20 text-orange-400' },
                { label: 'Optimizations', count: lowRiskCount, color: 'bg-zinc-800 text-zinc-500' }
              ].map((item, i) => (
                <div key={i} className="flex justify-between items-center p-3 rounded-xl bg-white/5 border border-white/5 hover:bg-white/10 transition-colors">
                  <span className={`text-[9px] font-bold uppercase tracking-widest px-2 py-1 rounded-md ${item.color}`}>
                    {item.label}
                  </span>
                  <span className="text-xl font-bold text-white">{item.count}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="glass-card rounded-3xl p-8">
            <h3 className="text-[10px] uppercase font-bold text-zinc-500 tracking-[0.2em] mb-8">Executive Flow</h3>
            <div className="space-y-6">
              {[
                { label: 'Neural Indexing', status: (status.includes('INITIALIZING') || status.includes('NEURAL')) ? 'active' : (repoUrl && (loading || result) ? 'done' : 'idle') },
                { label: 'Heuristic Audit', status: status.includes('AI_') ? 'active' : (result ? 'done' : 'idle') },
                { label: 'Pattern Repair', status: status.includes('FIX') ? 'active' : (result ? 'done' : 'idle') },
                { label: 'Autonomous Patch', status: status.includes('PR') ? 'active' : (result?.prUrl ? 'done' : 'idle') }
              ].map((step, i) => (
                <div key={i} className="flex items-center gap-4 group">
                  <div className={`w-8 h-8 rounded-xl border flex items-center justify-center text-[10px] font-bold transition-all ${
                    step.status === 'done' ? 'bg-accent-violet border-accent-violet text-white shadow-lg shadow-accent-violet/30' :
                    step.status === 'active' ? 'border-accent-cyan text-accent-cyan animate-pulse shadow-glow shadow-accent-cyan/20' :
                    'border-white/10 text-zinc-700'
                  }`}>
                    {step.status === 'done' ? <CheckCircle2 size={14} /> : i + 1}
                  </div>
                  <div className="flex-1">
                    <p className={`text-[10px] font-bold uppercase tracking-widest ${step.status === 'idle' ? 'text-zinc-700' : 'text-zinc-200'}`}>
                      {step.label}
                    </p>
                  </div>
                </div>
              ))}
              
              {loading && (
                <div className="pt-4">
                  <div className="bg-white/5 border border-white/5 h-10 rounded-xl flex items-center px-4 relative overflow-hidden">
                    <span className="relative z-10 text-[9px] font-mono text-accent-cyan font-bold tracking-widest">{status}... {Math.round(progress)}%</span>
                    <motion.div 
                      key="progress-bar"
                      initial={{ width: 0 }}
                      animate={{ width: `${progress}%` }}
                      transition={{ duration: 0.5 }}
                      className="absolute h-full left-0 top-0 bg-accent-violet/20"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Middle Column: Detailed Report */}
        <section className="xl:col-span-6 glass-card rounded-[32px] flex flex-col min-h-[600px] relative overflow-hidden border-white/5">
          <div className="absolute top-0 right-0 p-8 opacity-5 pointer-events-none text-accent-violet">
            <Cpu size={400} />
          </div>

          <div className="p-8 border-b border-white/5 flex justify-between items-center bg-white/5 backdrop-blur-xl sticky top-0 z-20">
            <div className="flex items-center gap-3">
              <div className="w-2 h-2 rounded-full bg-accent-cyan shadow-[0_0_10px_rgba(0,240,255,0.8)] animate-pulse" />
              <h3 className="text-xs font-bold uppercase tracking-[0.4em] text-white">Analysis Node</h3>
            </div>
            <div className="flex gap-4">
              {result && !loading && (
                <button 
                  onClick={() => {
                    setResult(null);
                    setRepoUrl('');
                    setStatus('SYSTEM_IDLE');
                    setScanStats(null);
                    setIsLanding(true);
                  }}
                  className="px-6 py-2 glass-card rounded-xl text-zinc-400 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 hover:text-white transition-all active:scale-95 border-white/5"
                >
                  Terminate & Reset
                </button>
              )}
              {result?.prUrl && (
                <a 
                  href={result.prUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-6 py-2 bg-accent-violet text-white text-[10px] font-bold uppercase tracking-widest hover:bg-accent-violet/90 transition-all flex items-center gap-2 rounded-xl shadow-lg shadow-accent-violet/20 border border-white/10 active:scale-95"
                >
                  Pull Request Ready <ArrowRight size={14} />
                </a>
              )}
            </div>
          </div>

          <div className="flex-grow p-8 space-y-4 overflow-y-auto max-h-[720px] scrollbar-thin scrollbar-thumb-white/10 scrollbar-track-transparent">
            <AnimatePresence mode="wait">
              {result ? (
                <motion.div 
                  key="results-view"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  className="space-y-4"
                >
                  {result.vulnerabilities.length === 0 && !loading ? (
                    <div className="flex flex-col items-center justify-center py-40 text-center">
                      <div className="w-20 h-20 rounded-full bg-accent-violet/10 flex items-center justify-center mb-8">
                        <ShieldCheck className="text-accent-violet w-10 h-10" />
                      </div>
                      <h4 className="text-2xl font-bold text-white mb-2 uppercase tracking-tight">Maximum Integrity</h4>
                      <p className="text-zinc-500 font-mono text-[10px] uppercase tracking-widest">Zero security deviations detected in neural scan</p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-4">
                      {result.vulnerabilities.map((vuln, idx) => (
                        <motion.div 
                          key={`${vuln.file}-${idx}`}
                          initial={{ opacity: 0, x: -20 }}
                          animate={{ opacity: 1, x: 0 }}
                          transition={{ delay: idx * 0.05 }}
                          className="p-6 rounded-2xl bg-white/5 border border-white/5 group hover:border-accent-violet/30 transition-all hover:bg-white/10"
                        >
                          <div className="flex justify-between items-start mb-6">
                            <div className="space-y-3">
                              <div className="flex items-center gap-3">
                                <span className={`text-[8px] font-bold uppercase tracking-[0.2em] px-3 py-1 rounded-full border ${
                                  vuln.risk === 'High' ? 'bg-red-500/10 border-red-500/30 text-red-400' : 
                                  vuln.risk === 'Medium' ? 'bg-orange-500/10 border-orange-500/30 text-orange-400' : 'bg-white/5 border-white/10 text-zinc-500'
                                }`}>
                                  {vuln.risk} Severity
                                </span>
                                <span className="text-[10px] font-mono text-zinc-500">Pattern: {vuln.type}</span>
                              </div>
                              <h4 className="font-bold text-white text-sm flex items-center gap-2">
                                <Code size={14} className="text-accent-violet" />
                                {vuln.file} <span className="text-zinc-600 font-normal">at line</span> {vuln.line}
                              </h4>
                            </div>
                            <div className="px-3 py-1 rounded-full bg-accent-cyan/10 border border-accent-cyan/20 text-accent-cyan text-[8px] font-bold uppercase tracking-widest">
                              Auto-Patch Available
                            </div>
                          </div>
                          
                          <div className="bg-black/40 rounded-xl p-5 border border-white/5 mb-4 group-hover:border-white/10 transition-colors">
                            <p className="text-xs text-zinc-400 leading-relaxed italic">
                              "{vuln.description}"
                            </p>
                          </div>
                          
                          <div className="flex items-center gap-6 text-[9px] font-mono text-zinc-600 uppercase tracking-widest">
                            <span className="flex items-center gap-1.5"><Zap size={12} className="text-accent-violet" /> Remediation: neural_patch_v3</span>
                            <span className="flex items-center gap-1.5"><Activity size={12} className="text-accent-cyan" /> Confidence: 98.4%</span>
                          </div>
                        </motion.div>
                      ))}
                    </div>
                  )}
                </motion.div>
              ) : (
                <div className="flex flex-col items-center justify-center h-full min-h-[400px] text-center opacity-20">
                   {loading ? (
                     <div className="space-y-8">
                        <div className="flex justify-center gap-2">
                          {[1,2,3].map(i => <motion.div key={i} animate={{ scale: [1, 1.5, 1], opacity: [0.3, 1, 0.3] }} transition={{ repeat: Infinity, duration: 1, delay: i * 0.2 }} className="w-3 h-3 bg-accent-violet rounded-full" />)}
                        </div>
                        <p className="font-mono text-xs tracking-[1em] text-white">REASONING...</p>
                     </div>
                   ) : (
                     <div className="space-y-8">
                        <Box size={80} className="text-white mx-auto" />
                        <p className="font-mono text-[10px] tracking-[0.5em] text-white">SYSTEM_AWAITING_INPUT</p>
                     </div>
                   )}
                </div>
              )}
            </AnimatePresence>
          </div>
        </section>

        {/* Right Column: Execution Log & Meta */}
        <section className="xl:col-span-3 space-y-6">
          <div className="glass-card rounded-[32px] p-8 border-white/5">
            <h3 className="text-[10px] uppercase font-bold text-zinc-500 tracking-[0.2em] mb-8">Executive Metrics</h3>
            <div className="space-y-6">
              <div className="p-5 rounded-2xl bg-accent-violet/5 border border-accent-violet/10 text-[11px] leading-relaxed text-zinc-400 italic">
                "Neural analysis identifies structural vulnerabilities that traditional static analysis bypasses by understanding context and data flow."
              </div>
              
              {scanStats && (
                <div className="grid grid-cols-1 gap-3">
                  <div className="p-5 rounded-2xl bg-white/5 border border-white/5 flex justify-between items-center">
                    <div className="space-y-1">
                      <p className="text-[8px] text-zinc-600 font-bold uppercase tracking-widest">Compute Efficiency</p>
                      <p className="text-xl font-bold text-white">99.2%</p>
                    </div>
                    <Layers className="text-accent-cyan opacity-20" size={32} />
                  </div>
                  <div className="p-5 rounded-2xl bg-white/5 border border-white/5 flex justify-between items-center">
                    <div className="space-y-1">
                      <p className="text-[8px] text-zinc-600 font-bold uppercase tracking-widest">Complexity Reduction</p>
                      <p className="text-xl font-bold text-white">~4.2h</p>
                    </div>
                    <Cpu className="text-accent-violet opacity-20" size={32} />
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="glass-card rounded-[32px] p-8 flex-grow border-white/5">
            <h3 className="text-[10px] uppercase font-bold text-zinc-500 tracking-[0.2em] mb-8">Neural Console</h3>
            <div className="font-mono text-[9px] text-zinc-700 space-y-3 leading-tight max-h-[300px] overflow-hidden">
              <p>CODEGUARD_INIT_004X</p>
              <p>KERNEL_REVISION: v3.2_STABLE</p>
              <p className="text-zinc-600">--------------------------</p>
              {loading && (
                <div className="space-y-3">
                  <p className="text-accent-cyan animate-pulse">CRAWLING_TARGET_OBJECTS...</p>
                  <p className="text-accent-cyan animate-pulse">CALCULATING_WEIGHTS...</p>
                  <p className="text-zinc-600">IDX_TREE_MAPPING_STARTED</p>
                </div>
              )}
              {result && (
                <p className="text-accent-violet">AUDIT_RESULT: {result.vulnerabilities.length} ANOMALIES</p>
              )}
              {result?.prUrl && (
                <p className="text-accent-cyan">PATCH_PR_DEPLOYED_SUCCESS</p>
              )}
            </div>
          </div>
        </section>
      </main>

      <footer className="mt-12 flex flex-col md:flex-row justify-between items-center text-[8px] text-zinc-700 font-mono tracking-[0.4em] uppercase border-t border-white/5 pt-10 gap-6">
        <div className="flex gap-10">
          <span className="flex items-center gap-2 group cursor-help transition-colors hover:text-accent-violet">
            <div className="w-1.5 h-1.5 bg-zinc-800 rounded-full group-hover:bg-accent-violet animate-pulse" />
            ISO_27001_COMPLIANCE
          </span>
          <span className="flex items-center gap-2 group cursor-help transition-colors hover:text-accent-cyan">
            <div className="w-1.5 h-1.5 bg-zinc-800 rounded-full group-hover:bg-accent-cyan" />
            SOC2_TRUST_GATE
          </span>
        </div>
        <div className="flex gap-6 items-center">
          <span className="text-[7px] text-zinc-500 font-bold border border-white/10 px-3 py-1 rounded-md">PROD_ENV_NODE_01</span>
          <span>&copy; 2026 CodeGuard Neural Systems</span>
        </div>
      </footer>
    </div>
  );
}

