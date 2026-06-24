export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    // Serve hosted HTML files
    if (path.startsWith('/view') && path.length > 5) {
      return serveFile(path.slice(1), env);
    }

    // Telegram webhook endpoint
    if (path === '/webhook' && request.method === 'POST') {
      try {
        const update = await request.json();
        await handleUpdate(update, env);
      } catch (e) {
        console.error(e);
      }
      return new Response('OK', { status: 200 });
    }

    // Register webhook — visit /setup once after deploy
    if (path === '/setup') {
      return registerWebhook(request, env);
    }

    return new Response('HTML Host Bot is running! 🚀', { status: 200 });
  }
};


// ─────────────────────────────────────────────
// SERVE HOSTED FILE
// ─────────────────────────────────────────────

async function serveFile(fileKey, env) {
  const content = await env.FILES_KV.get(fileKey);

  if (!content) {
    return new Response(`<!DOCTYPE html><html><head><title>Not Found</title></head>
<body style="font-family:sans-serif;text-align:center;padding:60px">
<h1>404 – File Not Found</h1>
<p>This file may have been removed or the link is incorrect.</p>
</body></html>`, {
      status: 404,
      headers: { 'Content-Type': 'text/html; charset=utf-8' }
    });
  }

  return new Response(content, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=3600'
    }
  });
}


// ─────────────────────────────────────────────
// HANDLE TELEGRAM UPDATES
// ─────────────────────────────────────────────

async function handleUpdate(update, env) {
  const message = update.message || update.edited_message;
  if (!message) return;

  const chatId = message.chat.id;
  const text = message.text || '';

  if (text === '/start') {
    await sendMessage(chatId, env,
      `👋 *Welcome to HTML Host Bot!*\n\n` +
      `Send me any *.html* file and I'll host it instantly — *free, forever.*\n\n` +
      `✅ No ads\n✅ No watermarks\n✅ Permanent URL\n\n` +
      `Tap the 📎 attachment button and send your HTML file!`,
      'Markdown'
    );
    return;
  }

  if (text === '/help') {
    await sendMessage(chatId, env,
      `*How to use:*\n\n` +
      `1. Send any \`.html\` file to this bot\n` +
      `2. Get a permanent hosted URL instantly\n` +
      `3. Share it with anyone!\n\n` +
      `*Limits:*\n` +
      `• Max file size: 5MB\n` +
      `• Files are hosted forever\n\n` +
      `*Commands:*\n` +
      `/start – Welcome message\n` +
      `/help – Show this help`,
      'Markdown'
    );
    return;
  }

  if (message.document) {
    await handleFileUpload(message, chatId, env);
    return;
  }

  if (text && !text.startsWith('/')) {
    await sendMessage(chatId, env,
      `📎 Please send an *.html* file using the attachment button.\n\nType /help for instructions.`,
      'Markdown'
    );
  }
}


// ─────────────────────────────────────────────
// HANDLE FILE UPLOAD
// ─────────────────────────────────────────────

async function handleFileUpload(message, chatId, env) {
  const doc = message.document;
  const fileName = doc.file_name || 'file';
  const fileSize = doc.file_size || 0;

  // Only accept .html or .htm files
  const isHtml = fileName.endsWith('.html') || fileName.endsWith('.htm');
  if (!isHtml) {
    await sendMessage(chatId, env,
      `❌ Only *.html* or *.htm* files are supported.\n\nPlease send an HTML file.`,
      'Markdown'
    );
    return;
  }

  // Max 5MB
  const MAX_SIZE = 5 * 1024 * 1024;
  if (fileSize > MAX_SIZE) {
    await sendMessage(chatId, env,
      `❌ File too large! Maximum size is *5MB*.\n\nYour file: ${formatSize(fileSize)}`,
      'Markdown'
    );
    return;
  }

  await sendMessage(chatId, env, '⏳ Uploading your file, please wait...');

  // Get file path from Telegram
  const fileInfo = await telegramGetFile(doc.file_id, env);
  if (!fileInfo) {
    await sendMessage(chatId, env, '❌ Failed to get file from Telegram. Please try again.');
    return;
  }

  // Download file content
  const fileContent = await telegramDownloadFile(fileInfo.file_path, env);
  if (fileContent === null) {
    await sendMessage(chatId, env, '❌ Failed to download file. Please try again.');
    return;
  }

  // Generate unique key
  const fileKey = 'view' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  // Save to KV (permanent, no expiry)
  await env.FILES_KV.put(fileKey, fileContent);

  // Save metadata
  const meta = {
    fileName,
    fileSize,
    uploadedAt: new Date().toISOString(),
    chatId: chatId.toString()
  };
  await env.FILES_KV.put(fileKey + '_meta', JSON.stringify(meta));

  // Build hosted URL
  const hostedUrl = `https://${env.WORKER_DOMAIN}/${fileKey}`;

  await sendMessage(chatId, env,
    `✅ *Your file is now live!*\n\n` +
    `🔗 *URL:*\n${hostedUrl}\n\n` +
    `📁 File: \`${fileName}\`\n` +
    `📦 Size: ${formatSize(fileSize)}\n\n` +
    `_This link is permanent. No ads. No watermarks._`,
    'Markdown'
  );
}


// ─────────────────────────────────────────────
// TELEGRAM API HELPERS
// ─────────────────────────────────────────────

async function telegramGetFile(fileId, env) {
  const res = await fetch(
    `https://api.telegram.org/bot${env.BOT_TOKEN}/getFile?file_id=${fileId}`
  );
  const data = await res.json();
  return data.ok ? data.result : null;
}

async function telegramDownloadFile(filePath, env) {
  const res = await fetch(
    `https://api.telegram.org/file/bot${env.BOT_TOKEN}/${filePath}`
  );
  if (!res.ok) return null;
  return await res.text();
}

async function sendMessage(chatId, env, text, parseMode = null) {
  const body = { chat_id: chatId, text };
  if (parseMode) body.parse_mode = parseMode;

  await fetch(
    `https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }
  );
}


// ─────────────────────────────────────────────
// WEBHOOK REGISTRATION
// ─────────────────────────────────────────────

async function registerWebhook(request, env) {
  const workerUrl = `https://${new URL(request.url).hostname}/webhook`;
  const res = await fetch(
    `https://api.telegram.org/bot${env.BOT_TOKEN}/setWebhook`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: workerUrl,
        allowed_updates: ['message']
      })
    }
  );
  const data = await res.json();
  return new Response(JSON.stringify(data, null, 2), {
    headers: { 'Content-Type': 'application/json' }
  });
}


// ─────────────────────────────────────────────
// UTILITY
// ─────────────────────────────────────────────

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}
