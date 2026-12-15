import ReactMarkdown from 'react-markdown';
import React, { useState } from 'react';
import './App.css';

const devLog = (...args) => {
  if (process.env.NODE_ENV !== 'production') console.error(...args);
};

async function callGroq(prompt) {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${process.env.REACT_APP_GROQ_KEY}`,
    },
    body: JSON.stringify({
      model: 'openai/gpt-oss-20b',
      messages: [
        {
          role: 'system',
          content: 'You are an expert analyst and task automation agent. Give responses that match the complexity of the task.'
        },
        { role: 'user', content: prompt }
      ],
      max_tokens: 4096,
      temperature: 0.7,
    }),
  });
  const data = await res.json();
  if (data.error) {
    devLog('Fast request failed:', data.error);
    throw new Error('REQUEST_FAILED');
  }
  return data.choices[0].message.content;
}

async function callOpenRouter(prompt, model, cfg) {
  const body = {
    model,
    messages: [
      { role: 'system', content: cfg.system },
      { role: 'user', content: prompt },
    ],
    max_tokens: cfg.maxTokens,
    temperature: 0.5,
  };

  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${process.env.REACT_APP_OPENROUTER_KEY}`,
      'HTTP-Referer': typeof window !== 'undefined' ? window.location.origin : '',
      'X-Title': 'ClearPath AI Agent',
    },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (data.error) {
    devLog('Request error:', model, data.error);
    throw new Error('REQUEST_FAILED');
  }
  if (!data.choices?.[0]?.message?.content) {
    throw new Error('EMPTY_RESPONSE');
  }
  return data.choices[0].message.content;
}

async function callOpenRouterWithFallback(prompt, cfg) {
  for (const model of cfg.models) {
    try {
      return await callOpenRouter(prompt, model, cfg);
    } catch (err) {
      devLog('Attempt failed:', model, err.message);
    }
  }
  throw new Error('REQUEST_FAILED');
}

const MODE_CONFIG = {
  balanced: {
    models: [
      'nvidia/nemotron-3.5-lightning:free',
      'nvidia/nemotron-3.5-super-vl:free',
      'openrouter/free'
    ],
    system: 'You are an expert analyst and task automation agent. Give responses that match the complexity of the task.',
    guidance: 'Target approximately 300-350 words. Answer the main question immediately. Explain key concepts and reasoning, include concrete examples, and use comparison tables or checklists when useful. Cover important nuances and practical implications. Maintain substantive depth while keeping sentences efficient. End with a clear recommendation. Do not sacrifice important information merely to save tokens.',
    
  },
  detailed: {
    models: ['nvidia/nemotron-3-ultra-550b-a55b:free', 'nvidia/nemotron-3.5-super-vl:free', 'openrouter/free'],
    system: 'You are an expert analyst and task automation agent. Give responses that match the complexity of the task.',
    guidance: 'Write a comprehensive, in-depth answer of roughly 800-1000 words. Use clear headings. Explain the underlying concepts and the why, give real-world examples and short code snippets where relevant, cover trade-offs, edge cases and common pitfalls, add a decision framework or step-by-step plan, and finish with a summary and next steps. For plans or roadmaps, use weekly modules with concepts, practice and resources.',
    
  },
  code: {
    models: ['particle-ai/particle-1:free', 'cohere/north-mini-code:free', 'openrouter/free'],
    system: 'You are a senior software engineer. Write correct, idiomatic, complete, runnable code and explain it clearly. Include edge-case handling and don\'t truncate code blocks.',
    
  },
};

function parseAgentResponse(response) {
  if (!response || !response.trim()) {
    return {
      steps: [{ title: 'Completed', result: 'Task executed' }],
      finalResult: 'No content was generated. Please try again.',
    };
  }

  let text = response.trim();
  let parsed = null;

  // 1. Try markdown code block extraction
  const codeBlockMatch = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  const jsonCandidate = codeBlockMatch ? codeBlockMatch[1].trim() : text;

  try {
    parsed = JSON.parse(jsonCandidate);
  } catch {
    // 2. Try slicing between first { and last }
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
      try {
        parsed = JSON.parse(text.slice(firstBrace, lastBrace + 1));
      } catch {
        // 3. Fallback extraction of finalResult if JSON has unescaped quotes or newlines
        const finalMatch = text.match(/"finalResult"\s*:\s*"([\s\S]*?)"\s*\}?\s*$/);
        if (finalMatch) {
          const stepsMatch = text.match(/"steps"\s*:\s*(\[[\s\S]*?\])\s*,\s*"finalResult"/);
          let steps = [{ title: 'Executed', result: 'Task executed' }];
          if (stepsMatch) {
            try { steps = JSON.parse(stepsMatch[1]); } catch {}
          }
          const cleanFinal = finalMatch[1]
            .replace(/\\n/g, '\n')
            .replace(/\\"/g, '"')
            .replace(/\\\\/g, '\\');
          return { steps, finalResult: cleanFinal };
        }
      }
    }
  }

  if (parsed && typeof parsed === 'object') {
    let steps = Array.isArray(parsed.steps) && parsed.steps.length > 0
      ? parsed.steps
      : [{ title: 'Execution', result: 'Task completed' }];
    let finalResult = parsed.finalResult || parsed.result || parsed.answer || '';

    // If finalResult is an object or nested JSON string, unwrap it
    if (typeof finalResult === 'object') {
      finalResult = JSON.stringify(finalResult, null, 2);
    } else if (typeof finalResult === 'string' && finalResult.trim().startsWith('{') && finalResult.trim().endsWith('}')) {
      try {
        const inner = JSON.parse(finalResult);
        finalResult = inner.finalResult || inner.answer || inner.result || JSON.stringify(inner, null, 2);
      } catch {}
    }

    if (finalResult) {
      return { steps, finalResult };
    }
  }

  // 4. Fallback: If JSON parsing failed completely, the model outputted plain markdown text!
  const cleaned = text.replace(/^```(?:json|markdown)?\s*|\s*```$/g, '').trim();
  return {
    steps: [{ title: 'Planning', result: 'Analyzed' }, { title: 'Execution', result: 'Completed' }],
    finalResult: cleaned,
  };
}

function App() {
  const [task, setTask] = useState('');
  const [steps, setSteps] = useState([]);
  const [result, setResult] = useState('');
  const [phase, setPhase] = useState('idle');
  const [mode, setMode] = useState('fast'); // 'fast' | 'balanced' | 'detailed' | 'code'
  const [errorMessage, setErrorMessage] = useState('');

  async function runAgent() {
    if (!task.trim()) return;
    setSteps([]);
    setResult('');
    setErrorMessage('');
    setPhase('planning');

    try {
      const cfg = MODE_CONFIG[mode];
      const modeGuidance = cfg?.guidance || 'Provide a clear, balanced, and direct response.';

      const jsonPrompt = `You are a helpful task automation agent.
User request: "${task}"

Handling instructions:
1. If the request is a simple greeting or casual message (like "hi", "hello", "hey"):
   - Return 1-2 simple sub-tasks (e.g. "Greeting", "Ready for instructions").
   - In "finalResult", give a warm, natural greeting and invite the user to give a task. Do NOT write robotic sections.
2. If the request is an actual task or question:
   - Break it into 3-4 concise, execution-oriented sub-tasks (keep each step result to 1 sharp sentence).
   - In "finalResult", directly deliver the complete, high-quality solution. ${modeGuidance}
   - Never write meta-commentary about the prompt or the agent itself (e.g. do not say "Section 1: Task Interpretation"). Deliver actual results directly.

Respond ONLY in this JSON format:
{
  "steps": [
    {"title": "step title", "result": "1 sentence summary"}
  ],
  "finalResult": "Rich, formatted Markdown response"
}
No markdown outside the JSON, no preamble, only valid JSON.`;

const codePrompt = `User request: "${task}"

Respond in Markdown only (no JSON). Structure your answer as:
1. A short explanation of the approach and why you chose it.
2. The complete, working code in fenced blocks with the language tag. Include comments and handle edge cases.
3. A usage example with expected output.
4. Time and space complexity, and any pitfalls or alternatives worth knowing.`;
      const promptText = mode === 'code' ? codePrompt : jsonPrompt;

      const response = mode === 'fast'
        ? await callGroq(promptText)
        : await callOpenRouterWithFallback(promptText, MODE_CONFIG[mode]);

      const parsed = parseAgentResponse(response);

      setPhase('executing');
      for (let i = 0; i < parsed.steps.length; i++) {
        setSteps(parsed.steps.slice(0, i + 1).map((s) => ({ ...s, status: 'done' })));
        await new Promise((r) => setTimeout(r, 600));
      }

      setResult(parsed.finalResult);
      setPhase('done');
    } catch (err) {
      devLog('Agent error:', err);
      setErrorMessage('Something went wrong while processing your request');
      setPhase('error');
    }
  }

  function reset() {
    setTask('');
    setSteps([]);
    setResult('');
    setErrorMessage('');
    setPhase('idle');
  }

  return (
    <div className="app">
      <div className="container">
        <h1 className="title">ClearPath <span className="badge">AI Agent</span></h1>
        <p className="subtitle">Describe anything. ClearPath plans, executes, and delivers results.</p>

        {phase === 'idle' && (
          <div className="input-area">

            <div className="mode-selector">
              <button className={`mode-btn ${mode === 'fast' ? 'active' : ''}`} onClick={() => setMode('fast')}>⚡ Fast</button>
              <button className={`mode-btn ${mode === 'balanced' ? 'active' : ''}`} onClick={() => setMode('balanced')}>⚖️ Balanced</button>
              <button className={`mode-btn ${mode === 'detailed' ? 'active' : ''}`} onClick={() => setMode('detailed')}>🔍 Detailed</button>
              <button className={`mode-btn ${mode === 'code' ? 'active' : ''}`} onClick={() => setMode('code')}>💻 Code</button>
            </div>

            {mode === 'fast' && (
              <div className="mode-warning">⚡ <strong>Fast Mode:</strong> Quick responses via Groq. Results may be less detailed.</div>
            )}
            {mode === 'balanced' && (
              <div className="mode-warning">⚖️ <strong>Balanced Mode:</strong> Good mix of speed and depth.</div>
            )}
            {mode === 'detailed' && (
              <div className="mode-warning">🔍 <strong>Detailed Mode:</strong> Most thorough responses. May take 30-90 seconds.</div>
            )}
            {mode === 'code' && (
              <div className="mode-warning">💻 <strong>Code Mode:</strong> Optimized for programming and technical tasks.</div>
            )}

            <textarea
              value={task}
              onChange={(e) => setTask(e.target.value)}
              placeholder="e.g. Research the top 5 frameworks for building mobile apps"
              rows={3}
            />
            <button onClick={runAgent} disabled={!task.trim()}>Run Agent</button>
          </div>
        )}

        {phase !== 'idle' && (
          <div className="agent-area">
            <div className="task-pill">🎯 {task}</div>
            {phase === 'planning' && <div className="status">Building plan...</div>}

            {steps.length > 0 && (
              <div className="steps">
                <div className="steps-title">Execution Plan</div>
                {steps.map((step, i) => (
                  <div key={i} className="step step-done">
                    <div className="step-icon">✓</div>
                    <div className="step-content">
                      <div className="step-title">{step.title}</div>
                      {step.result && <div className="step-result">{step.result}</div>}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {result && (
              <div className="result">
                <div className="result-title">Result</div>
                <div className="result-body">
                  <ReactMarkdown>{result}</ReactMarkdown>
                </div>
              </div>
            )}

            {phase === 'done' && (
              <button className="reset-btn" onClick={reset}>New Task</button>
            )}

            {phase === 'error' && (
              <div className="error">{errorMessage ? `${errorMessage}. ` : 'Something went wrong. '}<span onClick={reset}>Try again</span></div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default App;
