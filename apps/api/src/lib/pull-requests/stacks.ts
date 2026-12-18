import { InvalidStackError } from './stacks.errors.js';

export type ChainLink = {
  number: number;
  state: 'open' | 'closed' | 'merged';
  baseRef: string;
  headRef: string;
  sameRepository: boolean;
  stacked: boolean;
};

/** Throws InvalidStackError naming the first broken rule; `stack` is the stack being extended, by its base and its current top's head. */
export function assertChain(
  links: ChainLink[],
  stack?: { baseRef: string; topHeadRef: string },
): void {
  if (links.length < 2 && !stack) {
    throw new InvalidStackError('A stack needs at least two pull requests');
  }

  const base = stack?.baseRef ?? links[0]!.baseRef;
  const seen = new Set<number>();
  for (const link of links) {
    if (seen.has(link.number)) {
      throw new InvalidStackError(`Pull request #${link.number} appears twice`);
    }
    seen.add(link.number);
    if (link.state !== 'open') {
      throw new InvalidStackError(`Pull request #${link.number} is not open`);
    }
    if (!link.sameRepository) {
      throw new InvalidStackError(
        `Pull request #${link.number} comes from a fork; stacks must be in one repository`,
      );
    }
    if (link.stacked) {
      throw new InvalidStackError(
        `Pull request #${link.number} is already in a stack`,
      );
    }
    // Once the entries below merged it would be retargeted onto its own head.
    if (link.headRef === base) {
      throw new InvalidStackError(
        `Pull request #${link.number} comes from ${base}, the base of the stack`,
      );
    }
  }

  const first = links[0]!;
  if (stack && first.baseRef !== stack.topHeadRef) {
    throw new InvalidStackError(
      `Pull request #${first.number} must be based on ${stack.topHeadRef}, the head of the top of the stack`,
    );
  }
  for (let i = 1; i < links.length; i++) {
    const previous = links[i - 1]!;
    if (links[i]!.baseRef !== previous.headRef) {
      throw new InvalidStackError(
        `Pull request #${links[i]!.number} must be based on ${previous.headRef}, the head of #${previous.number}`,
      );
    }
  }
}
