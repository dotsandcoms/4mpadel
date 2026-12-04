export const whatsappUrl = 'https://wa.me/27837909091';

export function getWhatsAppLink(message) {
  return `${whatsappUrl}?text=${encodeURIComponent(message)}`;
}
