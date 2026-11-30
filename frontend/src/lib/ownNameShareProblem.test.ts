import { describe, expect, it } from 'vitest';
import { ownNameShareProblem } from './ownNameShareProblem';

describe('ownNameShareProblem', () => {
  it('classifies owner name-sharing refusals', () => {
    expect(ownNameShareProblem(new Error('Original private name changed.'))).toBe('NAME_CHANGED');
    expect(ownNameShareProblem(new Error('Conflicting replica retained; never overwrite'))).toBe('CONFLICT');
    expect(ownNameShareProblem(new Error('Exact released name target required'))).toBe('NOT_SWITCHED_ON');
    expect(ownNameShareProblem(new Error('Private name maintenance changed.'))).toBe('SIGN_IN');
    expect(ownNameShareProblem(new Error('Request timed out'))).toBe('CONNECTION');
    expect(ownNameShareProblem(new Error('Something else'))).toBe('REFUSED');
  });
});
