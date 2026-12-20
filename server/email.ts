import { Resend } from 'resend';

export interface EmailConfigStatus {
  provider: 'resend';
  configured: boolean;
  missingKeys: string[];
}

export function getEmailConfigStatus(): EmailConfigStatus {
  const missingKeys: string[] = [];
  if (!process.env.RESEND_API_KEY?.trim()) missingKeys.push('RESEND_API_KEY');
  if (!process.env.RESEND_FROM_EMAIL?.trim()) missingKeys.push('RESEND_FROM_EMAIL');
  return {
    provider: 'resend',
    configured: missingKeys.length === 0,
    missingKeys,
  };
}

function getResendClient(): { client: Resend; from: string } {
  const apiKey = process.env.RESEND_API_KEY?.trim() || '';
  const from = process.env.RESEND_FROM_EMAIL?.trim() || '';
  if (!apiKey || !from) {
    throw new Error('RESEND_NOT_CONFIGURED');
  }
  return { client: new Resend(apiKey), from };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHttpUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return '#';
  } catch {
    return '#';
  }
}

function wrapEmailLayout(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(title)}</title>
  </head>
  <body style="margin:0;padding:24px;background-color:#F5F6F8;font-family:Inter,Arial,sans-serif;color:#14263D;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:12px;overflow:hidden;">
      <tr>
        <td style="background:#14263D;padding:20px 28px;">
          <span style="font-size:18px;font-weight:700;letter-spacing:-0.02em;color:#FFFFFF;">Retail<span style="color:#E87935;">360</span></span>
        </td>
      </tr>
      <tr>
        <td style="padding:28px;">
          ${bodyHtml}
        </td>
      </tr>
      <tr>
        <td style="padding:16px 28px;background:#F8FAFC;border-top:1px solid #E2E8F0;font-size:11px;color:#64748B;">
          Sent via Retail360. If you did not expect this message, you can safely ignore it.
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

export async function sendResendEmail(input: {
  to: string;
  subject: string;
  html: string;
  text: string;
}): Promise<{ id: string }> {
  const { client, from } = getResendClient();
  const { data, error } = await client.emails.send({
    from,
    to: [input.to],
    subject: input.subject,
    html: input.html,
    text: input.text,
  });
  if (error || !data?.id) {
    throw new Error(error?.message || 'Resend could not deliver this email.');
  }
  return { id: data.id };
}

function renderOtpCodeBlock(code: string): string {
  const digits = code.replace(/\D/g, '').slice(0, 6).split('');
  const cells = digits
    .map(
      (d) =>
        `<td style="width:44px;height:52px;text-align:center;vertical-align:middle;border:1px solid #CBD5E1;border-radius:8px;background:#F8FAFC;font-family:'IBM Plex Mono',Menlo,Consolas,monospace;font-size:26px;font-weight:700;color:#14263D;">${escapeHtml(d)}</td>`,
    )
    .join('<td style="width:8px;"></td>');
  return `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:24px auto;"><tr>${cells}</tr></table>`;
}

export function buildVerificationOtpEmail(input: {
  fullName?: string;
  code: string;
  expiresMinutes?: number;
}): { subject: string; html: string; text: string } {
  const minutes = input.expiresMinutes ?? 10;
  const greeting = input.fullName?.trim() ? `Hi ${escapeHtml(input.fullName.trim())},` : 'Hello,';
  const html = wrapEmailLayout(
    'Your Retail360 verification code',
    `<h1 style="margin:0 0 12px;font-size:20px;font-weight:600;color:#14263D;">Verify your email address</h1>
     <p style="margin:0 0 8px;font-size:14px;line-height:1.5;color:#334155;">${greeting} enter the 6-digit verification code below in Retail360 to activate your account.</p>
     ${renderOtpCodeBlock(input.code)}
     <p style="margin:0;font-size:12px;line-height:1.5;color:#64748B;">This code expires in <strong>${minutes} minutes</strong> and can only be used once. Never share this code with anyone.</p>`,
  );
  const text = `${input.fullName?.trim() ? `Hi ${input.fullName.trim()}, ` : ''}Your Retail360 verification code is: ${input.code}\n\nEnter this 6-digit code in Retail360 to activate your account. It expires in ${minutes} minutes and can only be used once.`;
  return { subject: 'Your Retail360 verification code', html, text };
}

export async function sendVerificationOtpEmail(input: {
  to: string;
  fullName?: string;
  code: string;
  expiresMinutes?: number;
}): Promise<{ id: string }> {
  const msg = buildVerificationOtpEmail(input);
  return sendResendEmail({
    to: input.to,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
  });
}

export function buildPasswordResetOtpEmail(input: {
  code: string;
  expiresMinutes?: number;
}): { subject: string; html: string; text: string } {
  const minutes = input.expiresMinutes ?? 10;
  const html = wrapEmailLayout(
    'Your Retail360 password reset code',
    `<h1 style="margin:0 0 12px;font-size:20px;font-weight:600;color:#14263D;">Reset your password</h1>
     <p style="margin:0 0 8px;font-size:14px;line-height:1.5;color:#334155;">We received a request to reset the password for your Retail360 account. Enter this 6-digit code in Retail360 to continue.</p>
     ${renderOtpCodeBlock(input.code)}
     <p style="margin:0;font-size:12px;line-height:1.5;color:#64748B;">This code expires in <strong>${minutes} minutes</strong> and can only be used once. If you did not request a password reset, you can safely ignore this email.</p>`,
  );
  const text = `Your Retail360 password reset code is: ${input.code}\n\nEnter this 6-digit code in Retail360 to reset your password. It expires in ${minutes} minutes and can only be used once.\n\nIf you did not request a password reset, ignore this email.`;
  return { subject: 'Your Retail360 password reset code', html, text };
}

export async function sendPasswordResetOtpEmail(input: {
  to: string;
  code: string;
  expiresMinutes?: number;
}): Promise<{ id: string }> {
  const msg = buildPasswordResetOtpEmail(input);
  return sendResendEmail({
    to: input.to,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
  });
}

export async function sendStaffInviteEmail(input: {
  to: string;
  businessName: string;
  role: string;
  inviteLink: string;
  expiresAtIso: string;
}): Promise<{ id: string }> {
  const safeLink = safeHttpUrl(input.inviteLink);
  const expiryText = new Date(input.expiresAtIso).toLocaleString('en-KE', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Africa/Nairobi',
  });
  const html = wrapEmailLayout(
    `Invitation to ${input.businessName}`,
    `<h1 style="margin:0 0 12px;font-size:20px;font-weight:600;color:#14263D;">You have been invited</h1>
     <p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#334155;"><strong>${escapeHtml(input.businessName)}</strong> invited you to join their Retail360 workspace as <strong>${escapeHtml(input.role.replace(/_/g, ' '))}</strong>.</p>
     <p style="margin:24px 0;">
       <a href="${escapeHtml(safeLink)}" style="display:inline-block;padding:12px 22px;background:#E87935;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:600;border-radius:8px;">Accept invitation</a>
     </p>
     <p style="margin:0;font-size:12px;color:#64748B;">Expires: ${escapeHtml(expiryText)} (EAT)</p>`,
  );
  const text = `${input.businessName} invited you to join Retail360 as ${input.role}.\nAccept invitation: ${safeLink}\nExpires: ${expiryText}`;
  return sendResendEmail({
    to: input.to,
    subject: `Invitation to join ${input.businessName} on Retail360`,
    html,
    text,
  });
}

export async function sendCashierTempCredentialsEmail(input: {
  to: string;
  fullName: string;
  businessName: string;
  branchName: string;
  employeeCode: string;
  role: string;
  tempPassword: string;
  loginUrl: string;
}): Promise<{ id: string }> {
  const safeLink = safeHttpUrl(input.loginUrl);
  const roleLabel = input.role.replace(/_/g, ' ');
  const html = wrapEmailLayout(
    `Your Retail360 account for ${input.businessName}`,
    `<h1 style="margin:0 0 12px;font-size:20px;font-weight:600;color:#14263D;">Your POS account is ready</h1>
     <p style="margin:0 0 14px;font-size:14px;line-height:1.5;color:#334155;">Hi ${escapeHtml(input.fullName)}, an administrator at <strong>${escapeHtml(input.businessName)}</strong> created your Retail360 account.</p>
     <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:16px 0;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;padding:14px;font-size:13px;">
       <tr><td style="padding:4px 0;color:#64748B;">Employee ID</td><td style="padding:4px 0;font-family:monospace;font-weight:600;color:#14263D;">${escapeHtml(input.employeeCode)}</td></tr>
       <tr><td style="padding:4px 0;color:#64748B;">Branch</td><td style="padding:4px 0;font-weight:600;color:#14263D;">${escapeHtml(input.branchName)}</td></tr>
       <tr><td style="padding:4px 0;color:#64748B;">Role</td><td style="padding:4px 0;color:#14263D;text-transform:capitalize;">${escapeHtml(roleLabel)}</td></tr>
       <tr><td style="padding:4px 0;color:#64748B;">Email</td><td style="padding:4px 0;font-family:monospace;color:#14263D;">${escapeHtml(input.to)}</td></tr>
       <tr><td style="padding:4px 0;color:#64748B;">Temporary password</td><td style="padding:4px 0;font-family:monospace;font-weight:700;color:#E87935;">${escapeHtml(input.tempPassword)}</td></tr>
     </table>
     <p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#334155;">You will be required to set your own permanent password immediately after signing in.</p>
     <p style="margin:20px 0;">
       <a href="${escapeHtml(safeLink)}" style="display:inline-block;padding:12px 22px;background:#14263D;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:600;border-radius:8px;">Sign in &amp; set password</a>
     </p>`,
  );
  const text = `Hi ${input.fullName},\n\nYour Retail360 account for ${input.businessName} (${input.branchName}) is ready.\nEmployee ID: ${input.employeeCode}\nRole: ${roleLabel}\nEmail: ${input.to}\nTemporary password: ${input.tempPassword}\n\nSign in here and set your own password immediately: ${safeLink}`;
  return sendResendEmail({
    to: input.to,
    subject: `Your Retail360 account for ${input.businessName}`,
    html,
    text,
  });
}

export async function sendReceiptEmail(input: {
  to: string;
  businessName: string;
  branchName?: string;
  kraPin?: string;
  receiptNo: string;
  currency: string;
  paymentMethod: string;
  paymentStatus?: string;
  cashierName: string;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  cashTenderedCents?: number;
  changeDueCents?: number;
  items: Array<{ name: string; quantity: number; unitPriceCents?: number; lineTotalCents: number }>;
  note?: string;
  verificationUrl?: string;
  returnPolicy?: string;
  thankYouMessage?: string;
  accentColor?: string;
}): Promise<{ id: string }> {
  const fmt = (cents: number) => `${escapeHtml(input.currency)} ${(cents / 100).toFixed(2)}`;
  const accent = /^#[0-9a-fA-F]{6}$/.test(input.accentColor || '') ? input.accentColor! : '#14263D';
  const rowsHtml = input.items
    .map(
      (item) => `<tr>
        <td style="padding:9px 0;border-bottom:1px solid #E2E8F0;font-size:13px;color:#0F172A;">
          <strong>${escapeHtml(String(item.quantity))}x</strong> ${escapeHtml(item.name)}
          ${typeof item.unitPriceCents === 'number' ? `<div style="font-size:11px;color:#64748B;">@ ${fmt(item.unitPriceCents)}</div>` : ''}
        </td>
        <td style="padding:9px 0;border-bottom:1px solid #E2E8F0;font-size:13px;color:#0F172A;text-align:right;font-family:monospace;white-space:nowrap;">${fmt(item.lineTotalCents)}</td>
      </tr>`,
    )
    .join('');

  const noteBlock = input.note?.trim()
    ? `<p style="margin:14px 0 0;font-size:12px;color:#475569;"><strong>Note:</strong> ${escapeHtml(input.note.trim())}</p>`
    : '';

  const verifyBlock = input.verificationUrl
    ? `<div style="margin:20px 0 0;padding:14px;border:1px solid #E2E8F0;border-radius:8px;background:#F8FAFC;text-align:center;">
         <p style="margin:0 0 8px;font-size:12px;color:#475569;">This receipt can be independently verified online.</p>
         <a href="${escapeHtml(input.verificationUrl)}" style="display:inline-block;padding:8px 18px;border-radius:6px;background:${accent};color:#FFFFFF;text-decoration:none;font-size:12px;font-weight:600;">Verify Receipt Authenticity</a>
       </div>`
    : '';

  const policyBlock = input.returnPolicy?.trim()
    ? `<p style="margin:16px 0 0;font-size:11px;color:#64748B;line-height:1.5;border-top:1px solid #E2E8F0;padding-top:12px;">${escapeHtml(input.returnPolicy.trim())}</p>`
    : '';

  const html = wrapEmailLayout(
    `Receipt ${input.receiptNo}`,
    `<div style="border-bottom:2px solid ${accent};padding-bottom:14px;margin-bottom:16px;">
       <h1 style="margin:0;font-size:20px;font-weight:700;color:${accent};">${escapeHtml(input.businessName)}</h1>
       ${input.branchName ? `<p style="margin:3px 0 0;font-size:12px;color:#475569;">${escapeHtml(input.branchName)}</p>` : ''}
       ${input.kraPin ? `<p style="margin:2px 0 0;font-size:11px;color:#64748B;font-family:monospace;">PIN: ${escapeHtml(input.kraPin)}</p>` : ''}
     </div>
     <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom:14px;font-size:12px;color:#475569;">
       <tr><td><strong>Receipt:</strong> <span style="font-family:monospace;">${escapeHtml(input.receiptNo)}</span></td><td style="text-align:right;">${escapeHtml(input.paymentMethod.replace(/_/g, ' ').toUpperCase())}</td></tr>
       <tr><td><strong>Cashier:</strong> ${escapeHtml(input.cashierName)}</td><td style="text-align:right;">${escapeHtml((input.paymentStatus || 'completed').replace(/_/g, ' ').toUpperCase())}</td></tr>
     </table>
     <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
       ${rowsHtml}
     </table>
     <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:14px;border-collapse:collapse;font-size:13px;">
       <tr><td style="padding:3px 0;color:#64748B;">Subtotal</td><td style="padding:3px 0;text-align:right;font-family:monospace;">${fmt(input.subtotalCents)}</td></tr>
       ${input.discountCents > 0 ? `<tr><td style="padding:3px 0;color:#64748B;">Discounts</td><td style="padding:3px 0;text-align:right;font-family:monospace;">-${fmt(input.discountCents)}</td></tr>` : ''}
       <tr><td style="padding:3px 0;color:#64748B;">Tax (VAT)</td><td style="padding:3px 0;text-align:right;font-family:monospace;">${fmt(input.taxCents)}</td></tr>
       <tr><td style="padding:10px 0 4px;border-top:2px solid ${accent};font-size:16px;font-weight:700;color:${accent};">Grand Total</td><td style="padding:10px 0 4px;border-top:2px solid ${accent};text-align:right;font-size:16px;font-weight:700;color:${accent};font-family:monospace;">${fmt(input.totalCents)}</td></tr>
       ${typeof input.cashTenderedCents === 'number' && input.cashTenderedCents > 0 ? `<tr><td style="padding:3px 0;color:#64748B;">Amount Received</td><td style="padding:3px 0;text-align:right;font-family:monospace;">${fmt(input.cashTenderedCents)}</td></tr><tr><td style="padding:3px 0;color:#64748B;">Change Given</td><td style="padding:3px 0;text-align:right;font-family:monospace;">${fmt(input.changeDueCents || 0)}</td></tr>` : ''}
     </table>
     ${noteBlock}
     ${verifyBlock}
     <p style="margin:18px 0 0;font-size:13px;font-weight:600;color:${accent};text-align:center;">${escapeHtml(input.thankYouMessage || 'Thank you for shopping with us.')}</p>
     ${policyBlock}`,
  );

  const itemsText = input.items
    .map((item) => `${item.quantity}x ${item.name} - ${input.currency} ${(item.lineTotalCents / 100).toFixed(2)}`)
    .join('\n');
  const text = [
    input.businessName,
    ...(input.branchName ? [input.branchName] : []),
    `Receipt: ${input.receiptNo}`,
    `Cashier: ${input.cashierName}`,
    `Payment: ${input.paymentMethod.replace(/_/g, ' ').toUpperCase()}`,
    '',
    itemsText,
    '',
    `Subtotal: ${input.currency} ${(input.subtotalCents / 100).toFixed(2)}`,
    ...(input.discountCents > 0 ? [`Discount: -${input.currency} ${(input.discountCents / 100).toFixed(2)}`] : []),
    `VAT: ${input.currency} ${(input.taxCents / 100).toFixed(2)}`,
    `Grand Total: ${input.currency} ${(input.totalCents / 100).toFixed(2)}`,
    ...(input.verificationUrl ? ['', `Verify: ${input.verificationUrl}`] : []),
    '',
    input.thankYouMessage || 'Thank you for shopping with us.',
  ].join('\n');

  return sendResendEmail({
    to: input.to,
    subject: `Your receipt ${input.receiptNo} from ${input.businessName}`,
    html,
    text,
  });
}
