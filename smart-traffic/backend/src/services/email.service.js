const { createTransporter } = require('../config/email');

// ─── Driver Credentials Email ─────────────────────────────────────────────────
const sendDriverCredentials = async ({ name, email, driverId, password }) => {
  const transporter = createTransporter();
  const html = `
    <!DOCTYPE html><html><head><meta charset="UTF-8">
    <style>
      body{font-family:Arial,sans-serif;background:#f4f4f4;margin:0;padding:0}
      .wrap{max-width:560px;margin:40px auto;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.1)}
      .hdr{background:#1A3C6E;padding:32px;text-align:center}
      .hdr h1{color:#fff;margin:0;font-size:22px}
      .hdr p{color:#aac4e8;margin:8px 0 0}
      .body{padding:32px}
      .body p{color:#444;line-height:1.6}
      .creds{background:#EEF4FB;border-left:4px solid #2E75B6;border-radius:4px;padding:20px 24px;margin:24px 0}
      .creds p{margin:8px 0;color:#222}
      .warn{background:#FFF8E1;border-left:4px solid #FFC107;padding:12px 16px;border-radius:4px;margin-top:16px}
      .warn p{color:#666;font-size:13px;margin:0}
      .ftr{background:#f9f9f9;padding:20px 32px;text-align:center;color:#999;font-size:12px}
    </style></head><body>
    <div class="wrap">
      <div class="hdr"><h1>🚦 Smart Traffic System</h1><p>Emergency Vehicle Access Portal</p></div>
      <div class="body">
        <p>Hello <strong>${name}</strong>,</p>
        <p>Your emergency driver account has been created.</p>
        <div class="creds">
          <p><strong>Driver ID:</strong> ${driverId}</p>
          <p><strong>Password:</strong> ${password}</p>
        </div>
      </div>
      <div class="ftr"><p>Smart Traffic Automation System © ${new Date().getFullYear()}</p></div>
    </div></body></html>
  `;
  try {
    await transporter.sendMail({
      from: `"Smart Traffic System" <${process.env.SMTP_USER}>`,
      to: email,
      subject: `Your Driver Account Credentials — ID: ${driverId}`,
      html,
    });
    console.log(`📧 Credentials sent to ${email}`);
    return true;
  } catch (err) {
    console.error(`❌ Email failed to ${email}:`, err.message);
    return false;
  }
};

// ─── Alert Email to Admin ─────────────────────────────────────────────────────
const ALERT_COLORS = {
  'VEHICLE DELAYED':      { bg: '#FFF3CD', border: '#FFC107', icon: '🕐', badge: '#856404' },
  'GPS LOST':             { bg: '#FFF3CD', border: '#FF8C00', icon: '📡', badge: '#7a4400' },
  'SESSION AUTO-STOPPED': { bg: '#FDECEA', border: '#E63946', icon: '🛑', badge: '#842029' },
};

const sendAlertEmail = async ({ adminEmail, alertType, driverName, message }) => {
  const transporter = createTransporter();
  const color  = ALERT_COLORS[alertType] || { bg: '#f8f9fa', border: '#6c757d', icon: '⚠️', badge: '#495057' };
  const time   = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true });

  const html = `
    <!DOCTYPE html><html><head><meta charset="UTF-8">
    <style>
      body{font-family:Arial,sans-serif;background:#f0f2f5;margin:0;padding:0}
      .wrap{max-width:580px;margin:40px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,.12)}
      .hdr{background:#0a1628;padding:28px 32px;display:flex;align-items:center;gap:12px}
      .hdr h1{color:#fff;margin:0;font-size:20px}
      .hdr span{color:#00d2be;font-size:13px;font-weight:600;letter-spacing:1px;text-transform:uppercase}
      .alert-badge{
        background:${color.bg};border-left:5px solid ${color.border};
        padding:20px 24px;margin:24px;border-radius:6px
      }
      .alert-badge .type{color:${color.badge};font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px}
      .alert-badge .msg{color:#333;font-size:15px;line-height:1.6;margin:0}
      .details{padding:0 24px 24px}
      .details table{width:100%;border-collapse:collapse}
      .details td{padding:10px 12px;font-size:14px;border-bottom:1px solid #f0f0f0}
      .details td:first-child{color:#888;width:140px;font-weight:600}
      .details td:last-child{color:#222}
      .cta{margin:24px;text-align:center}
      .cta a{
        display:inline-block;background:#0a1628;color:#fff;
        padding:12px 28px;border-radius:8px;text-decoration:none;
        font-size:14px;font-weight:600
      }
      .ftr{background:#f9f9f9;padding:16px 24px;text-align:center;color:#aaa;font-size:12px;border-top:1px solid #eee}
    </style></head><body>
    <div class="wrap">
      <div class="hdr">
        <div>
          <h1>${color.icon} Emergency Alert</h1>
          <span>Smart Traffic System</span>
        </div>
      </div>
      <div class="alert-badge">
        <div class="type">${alertType}</div>
        <div class="msg">${message}</div>
      </div>
      <div class="details">
        <table>
          <tr><td>Driver</td><td><strong>${driverName}</strong></td></tr>
          <tr><td>Alert Type</td><td>${alertType}</td></tr>
          <tr><td>Time</td><td>${time}</td></tr>
          <tr><td>Action Required</td><td>Check admin dashboard immediately</td></tr>
        </table>
      </div>
      <div class="cta">
        <a href="${process.env.CLIENT_URL || 'http://localhost:5173'}">Open Admin Dashboard →</a>
      </div>
      <div class="ftr">Smart Traffic Automation System © ${new Date().getFullYear()} · Automated Alert</div>
    </div></body></html>
  `;

  try {
    await transporter.sendMail({
      from:    `"Smart Traffic Alerts" <${process.env.SMTP_USER}>`,
      to:      adminEmail,
      subject: `${color.icon} [${alertType}] Driver: ${driverName} — Action Required`,
      html,
    });
    return true;
  } catch (err) {
    console.error(`Alert email failed for ${adminEmail}:`, err.message);
    return false;
  }
};

module.exports = { sendDriverCredentials, sendAlertEmail };
