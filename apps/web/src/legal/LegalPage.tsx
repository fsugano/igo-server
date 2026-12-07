import { Markdown } from '../components/Markdown';
import privacy from './privacy.md?raw';
import terms from './terms.md?raw';

/** The terms of use (/terms) and the privacy policy (/privacy). The text lives in the .md files next to this one. */
export function LegalPage({ doc }: { doc: 'terms' | 'privacy' }) {
  return (
    <article className="card legal">
      <Markdown text={doc === 'terms' ? terms : privacy} />
    </article>
  );
}
