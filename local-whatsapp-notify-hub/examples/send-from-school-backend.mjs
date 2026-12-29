const whatsappUrl = process.env.LOCAL_WHATSAPP_URL || 'http://127.0.0.1:3210';
const whatsappKey = process.env.LOCAL_WHATSAPP_API_KEY;

export async function sendSchoolUpdate({ phone, studentName, update }) {
  if (!whatsappKey) throw new Error('Set LOCAL_WHATSAPP_API_KEY in the school backend environment.');

  const response = await fetch(`${whatsappUrl}/api/send`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${whatsappKey}`,
    },
    body: JSON.stringify({
      to: phone,
      message: `Hi ${studentName}, ${update}`,
    }),
  });

  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `WhatsApp send failed (${response.status}).`);
  return result;
}

