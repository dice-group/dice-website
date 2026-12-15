import React, { useEffect, useRef, useState } from 'react';
import fetch from 'isomorphic-unfetch';
import { FiMessageCircle, FiSend, FiX } from 'react-icons/fi';
import './styles/rag-search.css';

const RagResult = React.lazy(() => import('./RagResult'));

const examples = [
  'What is Clifford algebra?',
  'Who researches knowledge graphs?',
  'Find papers on question answering.',
];

export default function RagSearch() {
  const [open, setOpen] = useState(false);
  const launcher = useRef(null);
  const input = useRef(null);
  const body = useRef(null);
  const [submitted, setSubmitted] = useState('');
  const [question, setQuestion] = useState('');
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) input.current.focus();
  }, [open]);

  function close() {
    setOpen(false);
    launcher.current.focus();
  }

  async function ask(question) {
    if (loading || !question.trim()) return;

    body.current.scrollTop = 0;
    input.current.focus();
    setSubmitted(question.trim());
    setQuestion('');
    setLoading(true);
    setError('');
    setResult(null);

    const controller = new window.AbortController();
    const timeout = setTimeout(() => controller.abort(), 180000);

    try {
      const response = await fetch(process.env.GATSBY_RAG_API_URL, {
        signal: controller.signal,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          question: question.trim(),
        }),
      });

      let data;
      try {
        data = await response.json();
      } catch {
        throw new Error(
          `The RAG server returned an unreadable response (HTTP ${
            response.status
          }). ${
            response.status === 504
              ? 'The gateway timed out; the failing stage is unknown.'
              : 'The server or gateway may be unavailable. Please try again later.'
          }`
        );
      }

      if (!response.ok) {
        throw new Error(
          `${
            data?.error || `The RAG request failed (HTTP ${response.status}).`
          }${data?.requestId ? ` Request ID: ${data.requestId}` : ''}`
        );
      }

      setResult(data);
    } catch (err) {
      setQuestion(draft => draft || question);
      setError(
        err.name === 'AbortError'
          ? 'No answer arrived within 180 seconds. The failing stage is unknown: ' +
              'search, answer generation, or the connection may be slow. Please try again.'
          : err instanceof TypeError
          ? 'Could not connect to the RAG server. Check your connection and try again. ' +
            'The server may be offline or the browser may have blocked the connection.'
          : err.message
      );
    } finally {
      clearTimeout(timeout);
      setLoading(false);
    }
  }

  return (
    <div
      className="rag-search"
      onKeyDown={event => {
        if (open && event.key === 'Escape') close();
      }}
    >
      <button
        ref={launcher}
        type="button"
        className="rag-launcher"
        aria-expanded={open}
        aria-controls="ask"
        onClick={() => {
          if (open) close();
          else setOpen(true);
        }}
      >
        {open ? (
          <>
            <FiX aria-hidden="true" /> Close
          </>
        ) : (
          <>
            Ask DICE <FiMessageCircle aria-hidden="true" />
          </>
        )}
      </button>
      <section
        id="ask"
        className="rag-panel"
        role="dialog"
        aria-labelledby="ask-title"
        hidden={!open}
      >
        <div className="rag-header">
          <h2 id="ask-title">Ask DICE</h2>
          <button type="button" aria-label="Close Ask DICE" onClick={close}>
            <FiX aria-hidden="true" />
          </button>
        </div>
        <div className="rag-body" ref={body}>
          {!submitted ? (
            <div className="rag-welcome">
              <p>Ask about DICE projects, publications or people.</p>
              <h3>Example questions</h3>
              {examples.map(example => (
                <button
                  type="button"
                  key={example}
                  onClick={() => ask(example)}
                >
                  {example}
                </button>
              ))}
            </div>
          ) : (
            <p className="rag-question">{submitted}</p>
          )}
          <div role="status" aria-live="polite" aria-atomic="true">
            {loading && (
              <p className="rag-search-loading">
                <span className="rag-search-spinner" aria-hidden="true" />
                Searching the DICE website…
              </p>
            )}
          </div>
          {error && (
            <p className="rag-search-error" role="alert">
              {error}
            </p>
          )}

          <div aria-live="polite" aria-busy={loading}>
            {result && (
              <React.Suspense fallback={<p>Loading answer…</p>}>
                <RagResult result={result} />
              </React.Suspense>
            )}
          </div>
        </div>
        <form
          className="rag-search-form"
          onSubmit={event => {
            event.preventDefault();
            ask(question);
          }}
        >
          <input
            ref={input}
            aria-label="Your question"
            value={question}
            onChange={event => setQuestion(event.target.value)}
            placeholder="Ask a question…"
            required
          />
          <button
            type="submit"
            aria-label="Send question"
            disabled={loading || !question.trim()}
          >
            <FiSend aria-hidden="true" />
          </button>
        </form>
      </section>
    </div>
  );
}
