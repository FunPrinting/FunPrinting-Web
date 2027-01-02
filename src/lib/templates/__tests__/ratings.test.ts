import { describe, expect, it } from 'vitest';
import { applyDelta, averageOf, distribution, plainText, ratingDelta, reviewerName } from '../ratings';

describe('rating aggregates', () => {
  it('delta for create, edit, delete, hide and unhide', () => {
    expect(ratingDelta(null, { rating: 4, counted: true })).toEqual({ sum: 4, count: 1 });
    expect(ratingDelta({ rating: 4, counted: true }, { rating: 2, counted: true })).toEqual({ sum: -2, count: 0 });
    expect(ratingDelta({ rating: 4, counted: true }, null)).toEqual({ sum: -4, count: -1 });
    expect(ratingDelta({ rating: 4, counted: true }, { rating: 4, counted: false })).toEqual({ sum: -4, count: -1 });
    expect(ratingDelta({ rating: 4, counted: false }, { rating: 5, counted: false })).toEqual({ sum: 0, count: 0 });
    expect(ratingDelta({ rating: 3, counted: false }, { rating: 3, counted: true })).toEqual({ sum: 3, count: 1 });
  });
  it('applying deltas gives the running average, never negative', () => {
    let a = applyDelta({}, { sum: 5, count: 1 });
    a = applyDelta(a, { sum: 4, count: 1 });
    a = applyDelta(a, { sum: 4, count: 1 });
    expect(a).toEqual({ sum: 13, count: 3, avg: 4.3 });
    a = applyDelta(a, { sum: -13, count: -3 });
    expect(a).toEqual({ sum: 0, count: 0, avg: 0 });
    expect(applyDelta({ sum: 1, count: 0 }, { sum: -5, count: -1 })).toEqual({ sum: 0, count: 0, avg: 0 });
    expect(averageOf(23 * 4.6, 23)).toBe(4.6);
    expect(averageOf(0, 0)).toBe(0);
  });
  it('distribution runs 5★ to 1★ with shares', () => {
    expect(distribution({ 5: 3, 1: 1 })).toEqual([
      { stars: 5, count: 3, share: 0.75 },
      { stars: 4, count: 0, share: 0 },
      { stars: 3, count: 0, share: 0 },
      { stars: 2, count: 0, share: 0 },
      { stars: 1, count: 1, share: 0.25 },
    ]);
    expect(distribution({}).every((d) => d.share === 0)).toBe(true);
  });
  it('reviewer names and plain text', () => {
    expect(reviewerName('Riya Sharma')).toBe('Riya S.');
    expect(reviewerName('aman kumar verma')).toBe('aman V.');
    expect(reviewerName('Riya')).toBe('Riya');
    expect(reviewerName('  ')).toBe('Fun Printing user');
    expect(plainText('<a href="x">link</a>  text\n\n\n\nmore\u0007')).toBe('link text\n\nmore');
  });
});
