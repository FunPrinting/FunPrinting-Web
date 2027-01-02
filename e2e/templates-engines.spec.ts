import { expect, test } from '@playwright/test';
import { api, CUSTOMER, signIn, TEMPLATE } from './helpers';

const JOB = '22222222-2222-4222-8222-222222222222';
const WORD_URL = 'https://res.cloudinary.com/demo/raw/upload/filled.docx';
const FILE_URL = 'https://res.cloudinary.com/demo/raw/upload/lab.docx';

const ADVANCED_FIELDS = [
  { name: 'Name', label: 'Name', type: 'text', required: true },
  { name: 'Girls', label: 'Girls', type: 'yesno', required: false },
  { name: 'Experiments', label: 'Experiments', type: 'list', required: true, fields: [{ name: 'Title', label: 'Title', type: 'text', required: true }] },
];
const CLASSIC_FIELDS = [
  { name: 'Name', label: 'Name', type: 'text', required: true },
  { name: 'Title', label: 'Title', type: 'text', required: true },
];

test.describe('template engines and field types', () => {
  test('choose the engine on create: suggested one preselected, switching re-reads the fields', async ({ page }) => {
    await signIn(page, CUSTOMER);
    await api(page, '**/api/user/payout-settings', { success: true, payoutSettings: {} });
    await api(page, '**/api/pricing', { success: true, pricing: { templateCommissionPercent: 20 } });
    await api(page, '**/api/upload-presign', { supported: false });
    await api(page, '**/api/upload-raw-file', { success: true, url: FILE_URL });
    const extract = await api(page, '**/api/extract-placeholders', (req) => {
      const engine = req.postDataJSON()?.engine;
      return engine === 'classic'
        ? { success: true, engine: 'classic', suggestedEngine: 'docxtemplater', fields: CLASSIC_FIELDS, placeholders: ['Name', 'Title'] }
        : { success: true, engine: 'docxtemplater', suggestedEngine: 'docxtemplater', fields: ADVANCED_FIELDS, placeholders: ['Experiments', 'Girls', 'Name'] };
    });
    const create = await api(page, '**/api/templates/create', { success: true, templateId: 'tpl-new' });
    await page.goto('/templates/create');
    await page.locator('input[type=file]').setInputFiles({ name: 'Lab file.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from('PK\u0003\u0004 test') });
    const advanced = page.getByRole('radio', { name: /Advanced/ });
    await expect(advanced).toBeChecked();
    await expect(page.getByRole('listitem', { name: 'Field Experiments' })).toBeVisible();

    await page.getByRole('radio', { name: /Standard/ }).check();
    await expect(page.getByRole('listitem', { name: 'Field Title' })).toBeVisible();
    await expect(page.getByRole('listitem', { name: 'Field Experiments' })).toBeHidden();
    expect(extract.at(-1)!.body).toMatchObject({ fileUrl: FILE_URL, engine: 'classic' });

    await advanced.check();
    await expect(page.getByRole('listitem', { name: 'Field Experiments' })).toBeVisible();
    // The creator relabels a field
    await page.getByRole('listitem', { name: 'Field Name' }).getByLabel('Label').fill('Full name');
    await page.getByRole('button', { name: 'Save template' }).click();
    await expect(page.getByText('Template saved')).toBeVisible();
    expect(create[0].body).toMatchObject({
      engine: 'docxtemplater',
      pdfUrl: FILE_URL,
      placeholders: ['Name', 'Girls', 'Experiments'],
      fields: [{ name: 'Name', label: 'Full name', type: 'text' }, { name: 'Girls', type: 'yesno' }, { name: 'Experiments', type: 'list' }],
    });
  });

  test('fill a list, a dropdown and a yes/no field', async ({ page }) => {
    await signIn(page, CUSTOMER);
    const template = {
      ...TEMPLATE,
      engine: 'docxtemplater',
      placeholders: ['Name', 'Branch', 'Girls', 'Experiments'],
      formSchema: [],
      fields: [
        { name: 'Name', label: 'Full Name', type: 'text', required: true, help: 'As on your ID card' },
        { name: 'Branch', label: 'Branch', type: 'dropdown', required: true, options: ['CSE', 'ECE'] },
        { name: 'Girls', label: 'Girls’ hostel', type: 'yesno', required: false },
        { name: 'Experiments', label: 'Experiments', type: 'list', required: true, fields: [{ name: 'No', label: 'No', type: 'number', required: true }, { name: 'Title', label: 'Title', type: 'text', required: true }] },
      ],
    };
    await api(page, `**/api/templates/${TEMPLATE.id}`, { success: true, template });
    const generate = await api(page, '**/api/templates/generate-fill-pdf', { success: true, jobId: JOB, wordUrl: WORD_URL, status: 'processing' });
    await api(page, '**/api/templates/generation-status/**', { success: true, status: 'completed', progress: 100, wordUrl: WORD_URL });
    await page.goto(`/templates/fill/${TEMPLATE.id}`);
    await page.getByLabel(/Full Name/).fill('Riya Sharma');
    await expect(page.getByText('As on your ID card')).toBeVisible();
    await page.getByRole('combobox', { name: /Branch/ }).click();
    await page.getByRole('option', { name: 'ECE' }).click();
    await page.getByRole('switch', { name: /Girls’ hostel/ }).click();

    const row = (n: number) => page.getByRole('listitem', { name: `Experiments row ${n}` });
    // Required list: starts with one row
    await expect(row(1)).toBeVisible();
    // Missing row values are caught before sending
    await page.getByRole('button', { name: 'Create my document' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Please fill in' })).toContainText('Experiments row 1: No');
    await row(1).getByLabel(/No/).fill('1');
    await row(1).getByLabel(/Title/).fill('Ohm’s law');
    await page.getByRole('button', { name: 'Add row' }).click();
    await row(2).getByLabel(/No/).fill('2');
    await row(2).getByLabel(/Title/).fill('Kirchhoff');
    await page.getByRole('button', { name: 'Add row' }).click();
    await page.getByRole('button', { name: 'Remove row 3 of Experiments' }).click();
    await expect(row(3)).toBeHidden();

    await page.getByRole('button', { name: 'Create my document' }).click();
    await page.waitForURL(/\/loading/, { timeout: 15_000 });
    await expect.poll(() => generate.length).toBe(1);
    expect(generate[0].body).toEqual({
      templateId: TEMPLATE.id,
      formData: { Name: 'Riya Sharma', Branch: 'ECE', Girls: true, Experiments: [{ No: '1', Title: 'Ohm’s law' }, { No: '2', Title: 'Kirchhoff' }] },
    });
  });
});
