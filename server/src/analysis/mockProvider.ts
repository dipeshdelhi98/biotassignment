import type { FactCategory, Severity } from '@workbench/shared';
import { canonicalValue, parseAmount, parseDate } from './normalise.ts';
import type {
  AnalysisProvider,
  Extraction,
  ExtractionInput,
  PromptFact,
  Synthesis,
  SynthesisInput,
} from './provider.ts';

/**
 * Deterministic, rule-based stand-in for an LLM. It reads "Label: value" lines,
 * table rows and obligation sentences, so the whole app runs offline and tests are stable.
 * It goes through the same verification as a real model.
 */

interface Field {
  key: string;
  label: string;
  category: FactCategory;
  severity: Severity;
  pattern: RegExp;
}

const FIELDS: Field[] = [
  field('company_name', 'Company name', 'identity', 'high', /^((registered |legal )?(company|business|entity|legal|applicant|customer) name|applicant|licensee|licence holder|borrower|company)$/),
  field('registration_number', 'Registration number', 'identity', 'high', /^(company )?(registration|company) (number|no\.?)$/),
  field('director', 'Director', 'identity', 'medium', /^((managing )?director|authorised signatory)$/),
  field('registered_address', 'Registered address', 'address', 'medium', /^(registered (address|office)|address|business address|licensed premises)$/),
  field('licence_number', 'Licence number', 'licence', 'high', /^(trade )?licen[cs]e (number|no\.?)$/),
  field('licence_type', 'Licence type', 'licence', 'medium', /^(licen[cs]e type|licensed activity)$/),
  field('licence_expiry', 'Licence expiry', 'licence', 'high', /^(licen[cs]e )?(expiry|expiry date|valid until|expires)$/),
  field('revenue', 'Revenue', 'financial', 'high', /^(annual |total )?(revenue|turnover)$/),
  field('net_profit', 'Net profit', 'financial', 'high', /^net (profit|income)$/),
  field('total_assets', 'Total assets', 'financial', 'medium', /^total assets$/),
  field('total_liabilities', 'Total liabilities', 'financial', 'medium', /^total liabilities$/),
  field('facility_amount', 'Facility amount', 'financial', 'high', /^((requested )?(facility|loan) amount|requested facility)$/),
];

const FOCUS: [RegExp, FactCategory[]][] = [
  [/\bnames?\b|director|identit|registration/i, ['identity']],
  [/address|premises/i, ['address']],
  [/licen[cs]e|permit/i, ['licence']],
  [/financ|revenue|turnover|profit|asset|liabilit|amount/i, ['financial']],
  [/\bdates?\b|deadline|expir/i, ['date']],
  [/obligation|covenant|commitment/i, ['obligation']],
];

const PLACEHOLDER = /^(|-+|n\/?a|tbc|tbd|pending|unknown|not (provided|available|stated|supplied)|to be (confirmed|provided|advised))\.?$/i;
const OBLIGATION = /\b(shall|must|undertakes to|is required to|agrees to)\b/i;
const PERIOD = /\b(FY\s?\d{4}|(?:19|20)\d{2})\b/i;

function field(key: string, label: string, category: FactCategory, severity: Severity, pattern: RegExp): Field {
  return { key, label, category, severity, pattern };
}

export class MockProvider implements AnalysisProvider {
  readonly name = 'mock';

  async extract({ instruction, segments }: ExtractionInput): Promise<Extraction> {
    const focus = focusOf(instruction);
    const result: Extraction = { facts: [], gaps: [] };
    for (const { ref, text } of segments) {
      for (const line of text.split('\n')) {
        for (const { label, value, period } of readPairs(line)) {
          if (PLACEHOLDER.test(value)) {
            result.gaps.push({ segmentRef: ref, label, quote: line.trim() });
            continue;
          }
          const described = describe(label, value);
          const wanted =
            !focus ||
            focus.has(described.category) ||
            described.category === 'identity' ||
            (focus.has('date') && parseDate(value) !== null);
          // A name repeated under every year column is one fact, not one per year.
          const timeless = described.category === 'identity';
          const repeated =
            timeless &&
            result.facts.some((f) => f.segmentRef === ref && f.key === described.key && f.value === value);
          if (wanted && !repeated) {
            result.facts.push({
              segmentRef: ref,
              ...described,
              value,
              period: timeless ? null : period,
              quote: line.trim(),
            });
          }
        }
      }
      if (!focus || focus.has('obligation')) {
        for (const sentence of sentencesOf(text)) {
          if (!OBLIGATION.test(sentence)) continue;
          result.facts.push({
            segmentRef: ref,
            key: 'obligation',
            label: 'Obligation',
            value: sentence,
            category: 'obligation',
            period: null,
            quote: sentence,
          });
        }
      }
    }
    return result;
  }

  async synthesise({ documents, facts }: SynthesisInput): Promise<Synthesis> {
    const names = new Map(documents.map((d) => [d.ref, d.name]));
    const nameOf = (f: PromptFact): string => names.get(f.documentRef) ?? f.documentRef;
    const companies = groupByCompany(documents.map((d) => d.ref), facts);
    const byKey = Map.groupBy(
      facts.filter((f) => f.category !== 'obligation'),
      (f) => f.key,
    );

    const synthesis: Synthesis = { summary: [], comparison: [], discrepancies: [], missing: [] };
    for (const [key, group] of byKey) {
      const label = FIELDS.find((f) => f.key === key)?.label ?? group[0]!.label;
      const periods = new Set(group.map((f) => f.period));
      for (const period of periods.size > 1 ? periods : [undefined]) {
        const row = period === undefined ? group : group.filter((f) => f.period === period);
        const suffix = period === undefined ? '' : ` (${period ?? 'no period stated'})`;
        synthesis.comparison.push({ label: label + suffix, factRefs: row.map((f) => f.ref) });
      }
      for (const company of companies) {
        const conflict = findConflict(group.filter((f) => company.has(f.documentRef)));
        if (conflict.length < 2) continue;
        synthesis.discrepancies.push({
          title: `${label} differs between documents`,
          severity: FIELDS.find((f) => f.key === key)?.severity ?? 'low',
          explanation: explain(conflict, nameOf),
          factRefs: conflict.map((f) => f.ref),
        });
      }
    }
    const order: Severity[] = ['high', 'medium', 'low'];
    synthesis.discrepancies.sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity));
    synthesis.missing = findMissing(companies, facts);
    synthesis.summary = summarise(companies, facts, synthesis);
    return synthesis;
  }
}

function focusOf(instruction: string): Set<FactCategory> | null {
  const categories = FOCUS.flatMap(([pattern, found]) => (pattern.test(instruction) ? found : []));
  return categories.length > 0 ? new Set(categories) : null;
}

interface Pair {
  label: string;
  value: string;
  period: string | null;
}

function readPairs(line: string): Pair[] {
  const cells = line.split(' | ').flatMap((cell) => {
    const match = /^\s*([\p{L}][\p{L}\p{N} .()/&'-]{1,60}?)\s*:\s*(.*)$/u.exec(cell);
    return match ? [{ label: match[1]!, value: match[2]!.trim() }] : [];
  });
  const [first, ...rest] = cells;
  if (!first) return [];
  // "Line item: Revenue | FY2024: 100 | FY2025: 120" is one label with a value per period.
  if (rest.length > 0 && rest.every((c) => PERIOD.test(c.label))) {
    return rest.map((c) => ({ label: first.value, value: c.value, period: periodOf(c.label) }));
  }
  // "Field: Company name | Value: Acme Ltd" is a key-value table.
  if (rest.length === 1 && /^(value|detail|details)$/i.test(rest[0]!.label)) {
    return [{ label: first.value, value: rest[0]!.value, period: null }];
  }
  return cells.map(({ label, value }) => {
    const period = periodOf(label);
    return { label: label.replace(/\s*\([^)]*\)\s*$/, ''), value, period };
  });
}

function periodOf(label: string): string | null {
  const match = PERIOD.exec(label)?.[1];
  return match ? `FY${match.replace(/\D/g, '')}` : null;
}

function describe(label: string, value: string): Pick<Field, 'key' | 'label' | 'category'> {
  const plain = label.toLowerCase().trim();
  const known = FIELDS.find((f) => f.pattern.test(plain));
  if (known) return { key: known.key, label, category: known.category };
  const category = parseDate(value)
    ? 'date'
    : /^([A-Z]{3}|[£$€₹])\s?\d/.test(value) && parseAmount(value) !== null
      ? 'financial'
      : 'other';
  return { key: plain.replace(/[^a-z0-9]+/g, '_'), label, category };
}

function sentencesOf(text: string): string[] {
  return text
    .split('\n')
    .filter((line) => readPairs(line).length === 0)
    .join('\n')
    .split(/\n\s*\n|(?<=[.;])\s+(?=[A-Z\d])/)
    .map((s) => s.replace(/^\s*\d+(\.\d+)*[.)]?\s+/, '').trim())
    .filter((s) => s.length > 20);
}

/** Documents belong together when they share a company name or a registration number. */
function groupByCompany(documentRefs: string[], facts: PromptFact[]): Set<string>[] {
  let groups = documentRefs.map((ref) => ({
    refs: new Set([ref]),
    ids: new Set(
      facts
        .filter((f) => f.documentRef === ref && ['company_name', 'registration_number'].includes(f.key))
        .map((f) => canonicalValue(f.value, f.category)),
    ),
  }));
  for (let i = 0; i < groups.length; i++) {
    const current = groups[i]!;
    const match = groups.findIndex((g, j) => j > i && !g.ids.isDisjointFrom(current.ids));
    if (match === -1) continue;
    const other = groups[match]!;
    groups[i] = { refs: current.refs.union(other.refs), ids: current.ids.union(other.ids) };
    groups = groups.filter((_, j) => j !== match);
    i -= 1; // the merged group may now match another one
  }
  // Documents that name nobody can only be attributed when there is a single company.
  const named = groups.filter((g) => g.ids.size > 0);
  return named.length <= 1 ? [new Set(documentRefs)] : named.map((g) => g.refs);
}

function comparablePeriods(a: PromptFact, b: PromptFact): boolean {
  return !a.period || !b.period || a.period === b.period;
}

function findConflict(facts: PromptFact[]): PromptFact[] {
  const latest = facts.map((f) => f.period).filter((p) => p !== null).sort().at(-1);
  // A value with no period is compared with the most recent period only.
  const candidates = facts.filter((f) => !f.period || f.period === latest || facts.every((o) => o.period));
  const conflicting = candidates.filter((a) =>
    candidates.some(
      (b) =>
        a.documentRef !== b.documentRef &&
        comparablePeriods(a, b) &&
        canonicalValue(a.value, a.category) !== canonicalValue(b.value, b.category),
    ),
  );
  return conflicting;
}

function explain(facts: PromptFact[], nameOf: (f: PromptFact) => string): string {
  const byValue = Map.groupBy(facts, (f) => canonicalValue(f.value, f.category));
  const parts = [...byValue.values()].map((same) => {
    const period = same[0]!.period ? ` for ${same[0]!.period}` : '';
    return `"${same[0]!.value}"${period} in ${same.map(nameOf).join(', ')}`;
  });
  const amounts = facts.map((f) => (f.category === 'financial' ? parseAmount(f.value) : null));
  const known = amounts.filter((a) => a !== null);
  const low = Math.min(...known);
  const gap =
    known.length === facts.length && low > 0
      ? ` The highest value is ${Math.round(((Math.max(...known) - low) / low) * 100)}% above the lowest.`
      : '';
  return `The documents state ${parts.join('; ')}.${gap}`;
}

/** When several companies are compared, report figures that one has and another lacks. */
function findMissing(companies: Set<string>[], facts: PromptFact[]): Synthesis['missing'] {
  if (companies.length < 2) return [];
  return FIELDS.filter((f) => f.category === 'financial').flatMap(({ key, label }) => {
    const matching = facts.filter((f) => f.key === key);
    if (matching.length === 0) return [];
    return companies
      .filter((refs) => !matching.some((f) => refs.has(f.documentRef)))
      .map((refs) => ({
        documentRef: [...refs][0]!,
        item: label,
        reason: 'Stated for another company in this comparison, but not found for this one.',
        factRefs: matching.map((f) => f.ref),
      }));
  });
}

function summarise(companies: Set<string>[], facts: PromptFact[], synthesis: Synthesis): Synthesis['summary'] {
  const summary: Synthesis['summary'] = [];
  const identity = facts.filter((f) => f.key === 'company_name');
  if (identity.length > 0) {
    summary.push({
      text:
        companies.length > 1
          ? `The documents describe ${companies.length} different companies, so their values are compared but not treated as conflicts.`
          : `The documents appear to describe one company, ${identity[0]!.value}.`,
      factRefs: identity.map((f) => f.ref),
    });
  }
  const { discrepancies } = synthesis;
  if (discrepancies.length > 0) {
    const high = discrepancies.filter((d) => d.severity === 'high');
    summary.push({
      text: `${discrepancies.length} field(s) disagree between documents, ${high.length} of high severity. Review these first: ${discrepancies
        .slice(0, 3)
        .map((d) => d.title.replace(' differs between documents', '').toLowerCase())
        .join(', ')}.`,
      factRefs: discrepancies.slice(0, 3).flatMap((d) => d.factRefs),
    });
  }
  if (companies.length > 1) {
    for (const refs of companies) {
      const own = facts.filter((f) => refs.has(f.documentRef));
      const name = own.find((f) => f.key === 'company_name');
      const figures = ['revenue', 'net_profit', 'total_assets', 'total_liabilities'].flatMap((key) => {
        const values = own.filter((f) => f.key === key);
        return values.toSorted((a, b) => (b.period ?? '').localeCompare(a.period ?? '')).slice(0, 1);
      });
      if (!name || figures.length === 0) continue;
      summary.push({
        text: `${name.value}: ${figures
          .map((f) => `${f.label.toLowerCase()} ${f.value}${f.period ? ` (${f.period})` : ''}`)
          .join(', ')}.`,
        factRefs: [name.ref, ...figures.map((f) => f.ref)],
      });
    }
  }
  const obligations = facts.filter((f) => f.category === 'obligation');
  if (obligations.length > 0) {
    summary.push({
      text: `${obligations.length} obligation(s) were found. They are listed under extracted facts.`,
      factRefs: obligations.map((f) => f.ref),
    });
  }
  return summary;
}
