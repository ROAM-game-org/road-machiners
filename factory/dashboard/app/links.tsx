import { readSnapshot } from './store';

export function getIssueUrl(issue: number): string { return `${readSnapshot().repoUrl}/issues/${issue}`; }

export function PublicLink({ text, href, itemKey }: { text: string; href: string; itemKey?: string }) {
  const url = new URL(href);
  if (url.protocol !== 'https:') throw new Error('Invalid public link');
  return <a href={url.href} rel="noopener noreferrer" data-key={itemKey ?? url.href}>{text}</a>;
}
export function IssueLink({ text, issue, itemKey }: { text: string; issue: number; itemKey?: string }) {
  return <PublicLink text={text} href={getIssueUrl(issue)} itemKey={itemKey} />;
}
