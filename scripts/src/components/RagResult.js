import React from 'react';
import Paper from './papers/paper';
import PersonInfo from './personInfo';
import RagAnswer from './RagAnswer';

export default function RagResult({ result }) {
  return (
    <div className="rag-search-result">
      <h3 className="rag-search-heading">Answer</h3>
      <RagAnswer answer={result.answer} />
      {result.sources?.length > 0 && (
        <div className="rag-search-sources">
          <h3 className="rag-search-heading">Sources</h3>
          <ul>
            {result.sources.map(source => (
              <li
                key={source.chunkId || source.uri}
                className={
                  ['paper', 'paper_chunk'].includes(source.kind) && source.paper
                    ? 'rag-search-paper'
                    : source.kind === 'person' && source.person
                    ? 'rag-search-person'
                    : undefined
                }
              >
                {['paper', 'paper_chunk'].includes(source.kind) &&
                source.paper ? (
                  <>
                    <Paper data={source.paper} />
                    {source.pages && source.pdfUrl && (
                      <div>
                        PDF pages{' '}
                        {source.pageRanges.map((range, index) => (
                          <React.Fragment key={`${range.start}-${range.end}`}>
                            {index > 0 && ', '}
                            <a
                              href={`${source.pdfUrl.split('#')[0]}#page=${
                                range.start
                              }`}
                            >
                              {range.start === range.end
                                ? range.start
                                : `${range.start}–${range.end}`}
                            </a>
                          </React.Fragment>
                        ))}
                      </div>
                    )}
                    {source.sections?.length > 0 && (
                      <div>Sections: {source.sections.join('; ')}</div>
                    )}
                    {source.kind === 'paper_chunk' && source.pdfUrl && (
                      <a
                        href={`${source.pdfUrl.split('#')[0]}#page=${
                          source.pageStart
                        }`}
                      >
                        PDF pages {source.pageStart}–{source.pageEnd}
                        {source.subsection || source.section
                          ? ` · ${source.subsection || source.section}`
                          : ''}
                      </a>
                    )}
                  </>
                ) : source.kind === 'person' && source.person ? (
                  <>
                    <PersonInfo data={source.person} />
                    <a href={source.path || source.uri}>
                      View full profile
                      <span aria-hidden="true"> ↗</span>
                    </a>
                  </>
                ) : (
                  <>
                    <a href={source.path || source.uri}>
                      {source.name || source.uri}
                      <span aria-hidden="true"> ↗</span>
                    </a>
                    {source.kind && (
                      <span className="rag-search-kind">{source.kind}</span>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
