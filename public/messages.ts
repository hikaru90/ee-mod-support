import { defineMessages, type Locale } from 'eigen-sdk/official'

/** The visitor chat's strings (the public chat page; plan/phase-support.md §3.1), en + de. */
export const visitorMessages = defineMessages('support', {
  en: {
    visitor_title: 'Chat',
    visitor_bot_name: 'Assistant',
    visitor_greeting: 'Hi! How can we help?',
    visitor_close: 'Close the chat',
    visitor_privacy: 'This chat is answered by AI from what we publish. We keep chats for {months} months, then delete them. Please don’t share passwords or card numbers.',
    visitor_placeholder: 'Write a message…',
    visitor_send: 'Send',
    visitor_talk_to_person: 'Talk to a person',
    visitor_person_asked: 'We’ve asked a person to join.',
    visitor_joined: '{name} joined',
    visitor_left: 'The assistant answers again.',
    visitor_closed: 'This chat is closed. Write again to start a new one.',
    visitor_typing: 'Typing…',
    visitor_sources: 'Sources',
    visitor_email_offer: 'Leave your email',
    visitor_email_placeholder: 'you@example.com',
    visitor_email_save: 'Save',
    visitor_email_saved: 'Thanks, we’ll use {email} to reply.',
    visitor_email_consent: 'We’ll store your email to reply and may contact you about your request.',
    visitor_unavailable: 'This chat is not available right now.',
    visitor_error: 'That didn’t go through. Please try again.',
    visitor_rate_limited: 'That was a lot at once. Please wait a moment.',
    visitor_you: 'You',
  },
  de: {
    visitor_title: 'Chat',
    visitor_bot_name: 'Assistent',
    visitor_greeting: 'Hallo! Wie können wir helfen?',
    visitor_close: 'Chat schließen',
    visitor_privacy: 'Diesen Chat beantwortet eine KI aus dem, was wir veröffentlichen. Wir bewahren Chats {months} Monate auf und löschen sie dann. Bitte teile keine Passwörter oder Kartennummern.',
    visitor_placeholder: 'Nachricht schreiben…',
    visitor_send: 'Senden',
    visitor_talk_to_person: 'Mit einem Menschen sprechen',
    visitor_person_asked: 'Wir haben einen Menschen dazugeholt.',
    visitor_joined: '{name} ist dazugekommen',
    visitor_left: 'Der Assistent antwortet wieder.',
    visitor_closed: 'Dieser Chat ist beendet. Schreib erneut, um einen neuen zu beginnen.',
    visitor_typing: 'Schreibt…',
    visitor_sources: 'Quellen',
    visitor_email_offer: 'E-Mail-Adresse hinterlassen',
    visitor_email_placeholder: 'du@beispiel.de',
    visitor_email_save: 'Speichern',
    visitor_email_saved: 'Danke, wir antworten an {email}.',
    visitor_email_consent: 'Wir speichern deine E-Mail-Adresse, um dir zu antworten, und melden uns eventuell zu deinem Anliegen.',
    visitor_unavailable: 'Dieser Chat ist gerade nicht verfügbar.',
    visitor_error: 'Das hat nicht geklappt. Bitte versuch es noch einmal.',
    visitor_rate_limited: 'Das war viel auf einmal. Bitte warte einen Moment.',
    visitor_you: 'Du',
  },
})

export type VisitorMessageKey = (typeof visitorMessages.keys)[number]

/** The visitor's language from the widget's `lang` (the page's or browser's BCP 47 tag): its primary subtag when we have strings for it. */
export function visitorLocale(lang: string | null): Locale {
  const primary = (lang ?? '').toLowerCase().split('-')[0]
  return primary === 'de' ? 'de' : 'en'
}

/** Every visitor string in one locale, with `{months}` filled (the page fills `{name}`/`{email}` itself). */
export function visitorStrings(locale: Locale, retentionMonths: number): Record<VisitorMessageKey, string> {
  return Object.fromEntries(
    // {name} and {email} stay placeholders: the page fills them with textContent-safe values it got live.
    visitorMessages.keys.map((k) => [k, visitorMessages.t(k, locale, { months: retentionMonths, name: '{name}', email: '{email}' })]),
  ) as Record<VisitorMessageKey, string>
}
