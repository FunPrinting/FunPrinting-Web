import { expect, test } from '@playwright/test';
import { api, CUSTOMER, PAYMENT_URL, signIn, stubPaymentPage, TEMPLATE } from './helpers';

const JOB = '11111111-1111-4111-8111-111111111111';
const WORD_URL = 'https://res.cloudinary.com/demo/raw/upload/filled.docx';
const PDF_URL = 'https://res.cloudinary.com/demo/raw/upload/filled.pdf';

test.describe('templates', () => {
  test('browse and search', async ({ page }) => {
    await signIn(page, null);
    const second = { ...TEMPLATE, id: 'tpl-2', name: 'Assignment front page', description: undefined, isPaid: true, price: 49, isMine: false, purchaseCount: 0, rank: null, isFavorite: false };
    await api(page, /\/api\/templates(\?.*)?$/, {
      success: true,
      templates: [{ ...TEMPLATE, isMine: false, purchaseCount: 3, rank: 1, isFavorite: false }, second],
    });
    const suggest = await api(page, /\/api\/templates\/suggest\?/, { success: true, suggestions: [{ id: 'tpl-2', name: 'Assignment front page', highlight: [[0, 6]] }] });
    const searches = await api(page, /\/api\/templates\/search\?/, (req) =>
      new URL(req.url()).searchParams.get('q') === 'Assignment front page'
        ? { success: true, templates: [second], total: 1, nextCursor: null, didYouMean: [] }
        : { success: true, templates: [], total: 0, nextCursor: null, didYouMean: [{ id: 'tpl-2', name: 'Assignment front page' }] }
    );
    await page.goto('/templates');
    await expect(page.getByText('Lab cover page')).toBeVisible();
    await expect(page.getByText('₹49')).toBeVisible();
    // No category filter any more
    await expect(page.getByRole('combobox', { name: 'Category' })).toHaveCount(0);
    // "/" focuses the search box; suggestions appear as you type, matched part in bold
    await page.locator('body').press('/');
    const box = page.getByRole('combobox', { name: 'Search templates' });
    await expect(box).toBeFocused();
    await box.pressSequentially('assig');
    const option = page.getByRole('option', { name: 'Assignment front page' });
    await expect(option).toBeVisible();
    await expect(option.locator('b')).toHaveText('Assign');
    expect(suggest.at(-1)?.url).toContain('q=assig');
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({ path: 'test-results/search-suggestions-1280x800.png' });
    await page.setViewportSize({ width: 412, height: 915 });
    await expect(option).toBeVisible();
    await page.screenshot({ path: 'test-results/search-suggestions-412x915.png' });
    await page.setViewportSize({ width: 1280, height: 800 });
    // Keyboard: ↓ then Enter picks the suggestion → results, shareable ?q=
    await box.press('ArrowDown');
    await expect(box).toHaveAttribute('aria-activedescendant', /.+/);
    await box.press('Enter');
    await expect(page).toHaveURL(/\?q=Assignment(\+|%20)front(\+|%20)page/);
    await expect(page.getByText('1 template for “Assignment front page”')).toBeVisible();
    await expect(page.getByText('Lab cover page')).toBeHidden();
    expect(searches.at(-1)?.url).toContain('view=all');
    // No results: closest names and a link to create one
    await box.fill('asignmnt frnt');
    await box.press('Enter');
    await expect(page.getByRole('heading', { name: /No templates match/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Assignment front page' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Create a template' })).toBeVisible();
    // Back button returns to the previous search
    await page.goBack();
    await expect(page.getByText('1 template for “Assignment front page”')).toBeVisible();
    await expect(box).toHaveValue('Assignment front page');
    // Clear (×) goes back to all templates; recent searches show when the box is empty
    await page.getByRole('button', { name: 'Clear search' }).click();
    await expect(page).toHaveURL(/\/templates$/);
    await expect(page.getByText('Lab cover page')).toBeVisible();
    await expect(page.getByRole('listbox', { name: 'Recent searches' }).getByRole('option')).toHaveCount(2);
    await page.getByRole('button', { name: 'Remove asignmnt frnt from recent searches' }).click();
    await expect(page.getByRole('listbox', { name: 'Recent searches' }).getByRole('option')).toHaveCount(1);
    await box.press('Escape');
    await expect(page.getByRole('listbox', { name: 'Recent searches' })).toBeHidden();
  });
  test('fill a free template, get the document, and send it to the order page', async ({ page }) => {
    await signIn(page, CUSTOMER);
    await api(page, `**/api/templates/${TEMPLATE.id}`, { success: true, template: TEMPLATE });
    const generate = await api(page, '**/api/templates/generate-fill-pdf', { success: true, jobId: JOB, wordUrl: WORD_URL, status: 'processing' });
    let polls = 0;
    await api(page, '**/api/templates/generation-status/**', () => (++polls < 2 ? { success: true, status: 'processing', progress: 60 } : { success: true, status: 'completed', progress: 100, pdfUrl: PDF_URL, wordUrl: WORD_URL }));
    // The order page downloads the PDF to add it as a document
    await page.route(PDF_URL, (r) => r.fulfill({ status: 404 }));

    await page.goto(`/templates/fill/${TEMPLATE.id}`);
    await page.getByLabel(/Full Name/).fill('Riya Sharma');
    await page.getByLabel(/Roll Number/).fill('42');
    await page.getByRole('button', { name: 'Create my document' }).click();

    // Wait for navigation to the loading page, then for polling to complete
    await page.waitForURL(/\/loading/, { timeout: 15_000 });
    await expect(page.getByRole('heading', { name: 'Your document is ready' })).toBeVisible({ timeout: 30_000 });
    expect(generate).toHaveLength(1);
    expect(generate[0].body).toMatchObject({ templateId: TEMPLATE.id, formData: { 'Full Name': 'Riya Sharma', 'Roll Number': '42' } });
    await expect(page).toHaveURL(new RegExp(`jobId=${JOB}`));

    // Refreshing resumes the same job instead of making a new document
    await page.reload();
    await expect(page.getByRole('heading', { name: /ready/i })).toBeVisible();
    expect(generate).toHaveLength(1);

    await page.getByRole('button', { name: /print/i }).first().click();
    // The order page adds the open step to the address (?step=…)
    await expect(page).toHaveURL(/\/order(\?|$)/);
  });

  test('a paid template goes to payment with the filled-in details', async ({ page }) => {
    await signIn(page, CUSTOMER);
    await api(page, `**/api/templates/${TEMPLATE.id}`, { success: true, template: { ...TEMPLATE, isPaid: true, price: 49 } });
    const checkout = await api(page, '**/api/checkout/template', { success: true, paymentUrl: PAYMENT_URL });
    await stubPaymentPage(page);

    await page.goto(`/templates/fill/${TEMPLATE.id}`);
    await page.getByLabel(/Full Name/).fill('Riya Sharma');
    await page.getByLabel(/Roll Number/).fill('42');
    await page.getByRole('button', { name: 'Review and pay' }).click();
    await page.getByRole('button', { name: /^Pay ₹/ }).click();

    await page.waitForURL(PAYMENT_URL);
    expect(checkout[0].body).toMatchObject({ templateId: TEMPLATE.id, formData: { 'Full Name': 'Riya Sharma', 'Roll Number': '42' } });
  });

  test('signing in from the form keeps what was typed', async ({ page }) => {
    await signIn(page, null);
    await api(page, `**/api/templates/${TEMPLATE.id}`, { success: true, template: TEMPLATE });
    await page.goto(`/templates/fill/${TEMPLATE.id}`);
    await page.getByLabel(/Full Name/).fill('Riya Sharma');
    await page.getByLabel(/Roll Number/).fill('42');
    await page.getByRole('button', { name: 'Sign in to continue' }).click();
    await expect(page.getByRole('dialog').getByRole('heading', { name: 'Sign in to continue' })).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
    await expect(page.getByLabel(/Full Name/)).toHaveValue('Riya Sharma');
  });

  test('creators see earnings for their paid templates', async ({ page }) => {
    await signIn(page, CUSTOMER);
    await api(page, '**/api/templates/my-templates', { success: true, templates: [{ ...TEMPLATE, isPaid: true, price: 49 }] });
    await api(page, `**/api/templates/${TEMPLATE.id}/earnings`, {
      success: true,
      earnings: [{ _id: 'e1', orderId: 'TPL-1', amount: 39.2, status: 'pending', createdAt: '2026-11-18T10:00:00.000Z' }],
      summary: { totalEarnings: 39.2, pendingEarnings: 39.2, paidEarnings: 0, totalCount: 1 },
    });
    await page.goto('/my-templates');
    await page.getByRole('button', { name: 'Earnings' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('TPL-1')).toBeVisible();
    await expect(dialog.getByText('₹39.20').first()).toBeVisible();
  });
  test('reviews: write one after using the template; the creator replies', async ({ page }) => {
    const summary = (reviews: Array<{ rating: number }>) => ({
      average: reviews.length ? Math.round((reviews.reduce((a, r) => a + r.rating, 0) / reviews.length) * 10) / 10 : 0,
      count: reviews.length,
      distribution: [5, 4, 3, 2, 1].map((stars) => {
        const count = reviews.filter((r) => r.rating === stars).length;
        return { stars, count, share: reviews.length ? count / reviews.length : 0 };
      }),
    });
    const other = { id: 'r1', userName: 'Aman V.', rating: 5, text: 'Saved me an hour before the lab submission.', createdAt: '2026-11-10T10:00:00.000Z', edited: false, reply: null as null | { text: string; at: string; edited: boolean }, isMine: false, hidden: false, reportedByMe: false };
    let mine: null | typeof other = null;
    await signIn(page, CUSTOMER);
    await api(page, `**/api/templates/${TEMPLATE.id}`, { success: true, template: TEMPLATE });
    const posted = await api(page, new RegExp(`/api/templates/${TEMPLATE.id}/reviews(\\?.*)?$`), (req) => {
      if (req.method() === 'POST') {
        const b = req.postDataJSON();
        mine = { ...other, id: 'r2', userName: 'Riya S.', rating: b.rating, text: b.text, isMine: true, createdAt: '2026-11-20T10:00:00.000Z' };
        return [201, { success: true, review: mine }];
      }
      const all = mine ? [mine, other] : [other];
      return { success: true, summary: summary(all), reviews: all, nextCursor: null, me: { signedIn: true, canReview: !mine, reason: null, message: null, isCreator: false, canReply: false, review: mine } };
    });
    await page.goto(`/templates/fill/${TEMPLATE.id}`);
    await expect(page.getByRole('heading', { name: 'Ratings and reviews' })).toBeVisible();
    await expect(page.getByText('Saved me an hour')).toBeVisible();
    await page.getByRole('button', { name: 'Write a review' }).click();
    await page.getByRole('radio', { name: '4 stars' }).click();
    await page.getByLabel('Your review').fill('Clear fields, printed perfectly.');
    await page.getByRole('button', { name: 'Post review' }).click();
    await expect(page.getByText('Your review', { exact: true })).toBeVisible();
    expect(posted.find((c) => c.method === 'POST')?.body).toEqual({ rating: 4, text: 'Clear fields, printed perfectly.' });
    await expect(page.getByText('2 ratings')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Write a review' })).toHaveCount(0);
  });
  test('reviews: not eligible explains why; the creator can reply', async ({ page }) => {
    const review = { id: 'r1', userName: 'Aman V.', rating: 4, text: 'Good, but the roll number field is small.', createdAt: '2026-11-10T10:00:00.000Z', edited: false, reply: null as null | { text: string; at: string; edited: boolean }, isMine: false, hidden: false, reportedByMe: false };
    await signIn(page, CUSTOMER);
    await api(page, `**/api/templates/${TEMPLATE.id}`, { success: true, template: { ...TEMPLATE, isOwner: true } });
    await api(page, new RegExp(`/api/templates/${TEMPLATE.id}/reviews(\\?.*)?$`), () => ({
      success: true,
      summary: { average: 4.6, count: 23, distribution: [{ stars: 5, count: 16, share: 16 / 23 }, { stars: 4, count: 5, share: 5 / 23 }, { stars: 3, count: 1, share: 1 / 23 }, { stars: 2, count: 0, share: 0 }, { stars: 1, count: 1, share: 1 / 23 }] },
      reviews: [review],
      nextCursor: null,
      me: { signedIn: true, canReview: false, reason: 'creator', message: 'You can’t review your own template.', isCreator: true, canReply: true, review: null },
    }));
    const replies = await api(page, `**/api/templates/${TEMPLATE.id}/reviews/r1/reply`, (req) => {
      review.reply = { text: req.postDataJSON().text, at: '2026-11-21T10:00:00.000Z', edited: false };
      return [201, { success: true, review }];
    });
    await page.goto(`/templates/fill/${TEMPLATE.id}`);
    await expect(page.getByText('You can’t review your own template.')).toBeVisible();
    await expect(page.getByText('23 ratings')).toBeVisible();
    await page.getByRole('button', { name: 'Reply', exact: true }).click();
    await page.getByLabel('Your reply').fill('Thanks! It grows with the text now.');
    await page.getByRole('button', { name: 'Post reply' }).click();
    await expect(page.getByText('Creator reply')).toBeVisible();
    await expect(page.getByText('Thanks! It grows with the text now.')).toBeVisible();
    expect(replies[0]).toMatchObject({ method: 'POST', body: { text: 'Thanks! It grows with the text now.' } });
    const section = page.locator('#reviews');
    await page.setViewportSize({ width: 1280, height: 800 });
    await section.scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'test-results/reviews-1280x800.png' });
    await page.setViewportSize({ width: 412, height: 915 });
    await section.scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'test-results/reviews-412x915.png' });
  });
});
