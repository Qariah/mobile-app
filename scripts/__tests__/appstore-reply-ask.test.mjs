// @ai
// Unit tests for scripts/lib/appstore-reply-ask.mjs (App Store review replies as owner asks).
import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {
  askBody,
  askKey,
  askReply,
  askTitle,
  ownerVerdict,
  parseAsk,
  shortReviewId,
  unrepliedReviews,
} from '../lib/appstore-reply-ask.mjs';

const review = (id, created, rating, title, body, replied = false) => ({
  id,
  attributes: {rating, title, body, territory: 'EGY', createdDate: created},
  relationships: {
    response: {
      data: replied ? {id: 'x', type: 'customerReviewResponses'} : null,
    },
  },
});

const ASC = {
  data: [
    review(
      '0000005f-1083-9b03-7344-37c400000000',
      '2026-11-21T17:34:55-08:00',
      5,
      'BEST. APP. EVER!',
      'I love it, it helps me memorize.',
    ),
    review(
      '0000005f-1083-9b03-6d06-d3c800000000',
      '2026-10-26T01:00:00-07:00',
      5,
      'Incomplete',
      'Fixed now, thank you.',
      true,
    ),
    review(
      '0000005f-1083-9b03-691d-561200000000',
      '2026-10-09T21:53:16-07:00',
      4,
      'Review of Uploaded Recordings',
      'I did find a missing phrase in one of the ayahs.',
    ),
    review(
      '0000005f-1083-9b03-6172-df8900000000',
      '2026-09-06T19:25:05-07:00',
      5,
      'كتاب',
      'قران',
    ),
    review(
      '0000005f-1083-9b03-51f5-948c00000000',
      '2026-07-03T10:00:00-07:00',
      3,
      'v1 review',
      'This is a review of the old app.',
    ),
  ],
};

describe('shortReviewId', () => {
  it('the last 8 significant hex digits', () => {
    assert.equal(
      shortReviewId('0000005f-1083-9b03-691d-561200000000'),
      '691d5612',
    );
    assert.equal(
      shortReviewId('0000005f-1083-9b03-7344-37c400000000'),
      '734437c4',
    );
    assert.equal(askKey('691d5612'), 'appstore-reply-691d5612');
  });
});

describe('unrepliedReviews', () => {
  it('drops a replied review, a review before the cutoff and a review with almost no text', () => {
    const r = unrepliedReviews(ASC, {since: '2026-08-11'});
    assert.deepEqual(
      r.map(x => x.short),
      ['734437c4', '691d5612'],
    );
    assert.equal(r[1].rating, 4);
  });
  it('an empty response gives no review', () => {
    assert.deepEqual(unrepliedReviews(null), []);
  });
});

describe('the ask', () => {
  const r = unrepliedReviews(ASC, {since: '2026-08-11'})[1];
  const draft = 'JazakAllahu khayran. Please email us the surah and the ayah.';
  const body = askBody(r, draft);

  it('the body round-trips the review id and the draft', () => {
    assert.deepEqual(parseAsk(body), {
      reviewId: '0000005f-1083-9b03-691d-561200000000',
      short: '691d5612',
      draft,
    });
  });
  it('an edited draft is the one that parseAsk reads', () => {
    const edited = body.replace(draft, 'A new text.');
    assert.equal(parseAsk(edited).draft, 'A new text.');
  });
  it('the body quotes the review, and the reply names both lines', () => {
    assert.match(body, /> I did find a missing phrase/);
    assert.match(
      askReply('691d5612'),
      /`send review 691d5612`.*`skip review 691d5612`/,
    );
    assert.ok(!askReply('691d5612').includes('\n'));
    assert.match(askTitle(r), /★4 \(EGY, 10-09\)/);
  });
  it('a body with no markers is not an ask', () => {
    assert.equal(parseAsk('no markers'), null);
  });
});

describe('ownerVerdict', () => {
  const owner = 'omar-zarka';
  const c = (login, body) => ({user: {login}, body});
  it('send from the owner', () => {
    assert.equal(
      ownerVerdict([c(owner, 'send review 691d5612')], '691d5612', {owner}),
      'send',
    );
  });
  it('the last line of the owner wins', () => {
    const v = ownerVerdict(
      [c(owner, 'send review 691d5612'), c(owner, 'skip review 691d5612')],
      '691d5612',
      {owner},
    );
    assert.equal(v, 'skip');
  });
  it('a line of another person, or for another review, does not count', () => {
    assert.equal(
      ownerVerdict([c('someone', 'send review 691d5612')], '691d5612', {owner}),
      null,
    );
    assert.equal(
      ownerVerdict([c(owner, 'send review 734437c4')], '691d5612', {owner}),
      null,
    );
  });
  it('a machine comment with a marker does not count', () => {
    assert.equal(
      ownerVerdict([c(owner, '<!-- x --> send review 691d5612')], '691d5612', {
        owner,
      }),
      null,
    );
  });
});
