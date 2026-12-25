import { writtenDate, type AppLocale } from "./config";

type Translation = readonly [de: string, zh: string];

/**
 * Sentences that shared code and the server return in English. The interface translates them when it shows them.
 * A sentence without an entry stays English. Texts that belong to a page are in messages/*.json.
 */
const PHRASES: Record<string, Translation> = {
  // Names
  "Notes": ["Notizen", "笔记"],
  "To-do": ["To-do", "待办"],
  "Calendar": ["Kalender", "日历"],
  "Files": ["Dateien", "文件"],
  "AI Partner": ["KI-Partner", "AI 伙伴"],
  "Proactive follow-up": ["Hinweise", "主动提示"],
  "Free": ["Kostenlos", "免费"],

  // Sign-in
  "Too many attempts. Wait a minute before trying again.": ["Zu viele Versuche. Warten Sie eine Minute und versuchen Sie es dann erneut.", "尝试次数过多，请等一分钟再试。"],
  "This code is invalid or has expired. Check the latest email or request a new code.": ["Dieser Code ist ungültig oder abgelaufen. Prüfen Sie die letzte E-Mail oder fordern Sie einen neuen Code an.", "验证码不正确或已过期。请查看最近的邮件，或重新获取。"],
  "That code could not be verified. Check the digits in your latest email and try again.": ["Dieser Code konnte nicht bestätigt werden. Prüfen Sie die Ziffern in der letzten E-Mail und versuchen Sie es erneut.", "验证码无法确认。请核对最近一封邮件里的数字后重试。"],
  "We couldn't verify your code right now. Please try again.": ["Der Code konnte gerade nicht geprüft werden. Bitte versuchen Sie es erneut.", "暂时无法验证，请再试一次。"],
  "Sign in to use the AI Partner.": ["Melden Sie sich an, um den KI-Partner zu nutzen.", "登录后即可使用 AI 伙伴。"],
  "Account sign-in could not be verified right now.": ["Ihre Anmeldung konnte gerade nicht geprüft werden.", "暂时无法确认你的登录状态。"],
  "Sign in again.": ["Melden Sie sich erneut an.", "请重新登录。"],
  "Your signed-in session could not be verified. Refresh the page and sign in again.": ["Ihre Anmeldung konnte nicht geprüft werden. Laden Sie die Seite neu und melden Sie sich erneut an.", "无法确认你的登录状态。请刷新页面后重新登录。"],
  "The signed-in account changed. Reload the AI Partner before continuing.": ["Das angemeldete Konto hat sich geändert. Laden Sie die Seite neu, bevor Sie fortfahren.", "登录的账号已变化，请刷新页面后继续。"],

  // Insights
  "Needs attention": ["Braucht Aufmerksamkeit", "需要注意"],
  "Coming up": ["Demnächst", "即将到来"],
  "Opportunity": ["Chance", "可以推进"],
  "Follow-up": ["Nachfassen", "跟进"],
  "The event is approaching, and its time or time zone still needs review.": ["Der Termin rückt näher, aber Uhrzeit oder Zeitzone sind noch zu prüfen.", "日程快到了，但时间或时区还需要确认。"],
  "This trip is coming up. Consider checking travel details and any preparation already in your To-do.": ["Diese Reise steht bald an. Prüfen Sie am besten die Reisedaten und die Vorbereitungen in Ihrem To-do.", "行程快到了。可以核对一下出行信息，以及待办里已有的准备事项。"],
  "The linked source changed; the previous question may no longer apply.": ["Der verknüpfte Eintrag wurde geändert. Die frühere Frage passt vielleicht nicht mehr.", "关联的记录有变化，之前的问题可能不再适用。"],
  "The agreed follow-up time for a confirmed blocker has arrived.": ["Es ist Zeit, den notierten offenen Punkt wieder anzusehen.", "约好回头看这个卡点的时间到了。"],
  "The user's selected follow-up or snooze time has arrived.": ["Der von Ihnen gewählte Zeitpunkt zum Nachsehen ist gekommen.", "你选择的跟进时间到了。"],
  "You connected this item for proactive follow-up.": ["Sie haben diesen Eintrag zum Nachfassen verknüpft.", "你已把这一项加入主动跟进。"],
  "This idea is marked In progress but has no next step saved.": ["Diese Idee ist in Arbeit, hat aber noch keinen nächsten Schritt.", "这个想法正在进行，但还没有记录下一步。"],
  "There has been no recorded progress for at least two weeks. Consider revisiting the next step.": ["Seit mindestens zwei Wochen wurde kein Fortschritt eingetragen. Sehen Sie sich den nächsten Schritt noch einmal an.", "至少两周没有记录进展了，可以重新看看下一步。"],
  "A newly created quotation task may need its drawings and technical requirements clarified.": ["Bei dieser neuen Angebotsaufgabe sind vielleicht noch Zeichnungen und technische Anforderungen zu klären.", "这个新的报价任务，可能还需要确认图纸和技术要求。"],
  "A newly created task has no recorded deadline; clarify the next step and timing.": ["Diese neue Aufgabe hat noch keine Frist. Klären Sie den nächsten Schritt und den Zeitpunkt.", "这个新任务还没有截止日期，可以确认下一步和时间。"],
  "The task is overdue or due within three calendar days in the user's time zone.": ["Diese Aufgabe ist überfällig oder in den nächsten drei Tagen fällig.", "这项任务已过期，或在三天内到期。"],

  // What an answer was based on
  "No AI provider used": ["Kein KI-Anbieter genutzt", "未使用 AI 服务商"],
  "Shared with DeepSeek": ["Mit DeepSeek geteilt", "已分享给 DeepSeek"],

  // Suggested plans
  "Enter a short title and description.": ["Geben Sie einen kurzen Titel und eine kurze Beschreibung ein.", "请填写简短的标题和说明。"],
  "When did you receive it? Confirm the receipt date in chat before scheduling.": ["Wann haben Sie es erhalten? Bestätigen Sie das Datum im Chat, bevor es eingeplant wird.", "你是什么时候收到的？安排之前，请先在聊天里确认收件日期。"],
  "A receipt date cannot be in the future.": ["Das Eingangsdatum darf nicht in der Zukunft liegen.", "收件日期不能是将来的日期。"],
  "Confirm the complete date, including the year.": ["Bestätigen Sie das vollständige Datum mit Jahr.", "请确认完整的日期，包括年份。"],
  "Choose an unambiguous local time, including daylight saving changes.": ["Wählen Sie eine eindeutige Uhrzeit. In der Nacht der Zeitumstellung gibt es manche Zeiten doppelt oder gar nicht.", "请选择明确的当地时间。夏令时切换当晚，有些时间会重复或不存在。"],
  "Choose a future reminder date and time.": ["Wählen Sie für die Erinnerung einen Zeitpunkt in der Zukunft.", "请选择将来的提醒日期和时间。"],
  "This date has passed. Check the original year.": ["Dieses Datum ist vorbei. Prüfen Sie das Jahr im Original.", "这个日期已经过去，请核对原件上的年份。"],

  // Limits
  "You've sent many AI requests in a short time. Try again in a few minutes.": ["Sie haben in kurzer Zeit viele Anfragen gesendet. Versuchen Sie es in ein paar Minuten erneut.", "短时间内提问太多了，请过几分钟再试。"],
  "You've used all AI points for this month. New points are added on the 1st. You can see your points in Settings.": ["Ihre KI-Punkte für diesen Monat sind aufgebraucht. Am 1. gibt es neue Punkte. Den Stand sehen Sie in den Einstellungen.", "本月的 AI 点数已用完，下个月 1 日会有新的点数。可以在设置里查看。"],
  "AI is paused for this account. Contact AIASK support.": ["KI ist für dieses Konto pausiert. Wenden Sie sich an den AIASK-Support.", "此账号的 AI 已暂停，请联系 AIASK 客服。"],
  "AIASK has reached its AI limit for this month. Try again later.": ["AIASK hat das KI-Limit für diesen Monat erreicht. Versuchen Sie es später erneut.", "AIASK 本月的 AI 用量已达上限，请以后再试。"],

  // Access to private data
  "Enable AI Data Access in Settings before sharing this private file with the AI service.": ["Erlauben Sie in den Einstellungen den Datenzugriff der KI, bevor Sie diese private Datei teilen.", "分享这个私人文件之前，请先在设置里开启 AI 数据访问。"],
  "Enable AI Data Access in Settings to use workspace records.": ["Erlauben Sie in den Einstellungen den Datenzugriff der KI, um Einträge aus Ihrem Workspace zu nutzen.", "要使用工作台里的记录，请在设置里开启 AI 数据访问。"],
  "Enable AI Data Access in Settings to use or modify a saved workbook.": ["Erlauben Sie in den Einstellungen den Datenzugriff der KI, um eine gespeicherte Tabelle zu nutzen oder zu ändern.", "要使用或修改已保存的表格，请在设置里开启 AI 数据访问。"],
  "Enable AI Data Access in Settings to retrieve a saved workbook.": ["Erlauben Sie in den Einstellungen den Datenzugriff der KI, um eine gespeicherte Tabelle abzurufen.", "要取回已保存的表格，请在设置里开启 AI 数据访问。"],
  "Enable AI Data Access in Settings to use a previously analyzed private document.": ["Erlauben Sie in den Einstellungen den Datenzugriff der KI, um ein früher gelesenes privates Dokument zu nutzen.", "要使用之前读取过的私人文件，请在设置里开启 AI 数据访问。"],
  "Enable AI Data Access in Settings to change a presentation made from a private file.": ["Erlauben Sie in den Einstellungen den Datenzugriff der KI, um eine Präsentation aus einer privaten Datei zu ändern.", "要修改由私人文件生成的演示文稿，请在设置里开启 AI 数据访问。"],
  "Enable AI Data Access in Settings to change a document made from a private file.": ["Erlauben Sie in den Einstellungen den Datenzugriff der KI, um ein Dokument aus einer privaten Datei zu ändern.", "要修改由私人文件生成的文档，请在设置里开启 AI 数据访问。"],
  "Enable AI Data Access in Settings to change an email made from a private file.": ["Erlauben Sie in den Einstellungen den Datenzugriff der KI, um eine E-Mail aus einer privaten Datei zu ändern.", "要修改根据私人文件写的邮件，请在设置里开启 AI 数据访问。"],
  "Enable AI Data Access in Settings to analyse data from a private file.": ["Erlauben Sie in den Einstellungen den Datenzugriff der KI, um Daten aus einer privaten Datei auszuwerten.", "要分析私人文件里的数据，请在设置里开启 AI 数据访问。"],
  "Enable AI Data Access to download a spreadsheet made from private document analysis.": ["Erlauben Sie den Datenzugriff der KI, um eine Tabelle aus privaten Dokumenten herunterzuladen.", "要下载由私人文件生成的表格，请先开启 AI 数据访问。"],

  // Conversation
  "The idea or conversation context is too long. Shorten it and try again.": ["Die Nachricht oder das Gespräch ist zu lang. Kürzen Sie den Text und versuchen Sie es erneut.", "内容或对话太长，请缩短后重试。"],
  "Reload your workspace before continuing.": ["Laden Sie die Seite neu, bevor Sie fortfahren.", "请刷新页面后继续。"],
  "Reload your workspace.": ["Laden Sie die Seite neu.", "请刷新页面。"],
  "Could not verify the previous request.": ["Die vorherige Anfrage konnte nicht geprüft werden.", "无法确认上一次请求。"],
  "Please specify a valid calendar date or supported range.": ["Bitte nennen Sie ein gültiges Datum oder einen passenden Zeitraum.", "请给出有效的日期或时间范围。"],
  "Start a new message for a different question.": ["Schreiben Sie für eine andere Frage eine neue Nachricht.", "如果是别的问题，请发一条新消息。"],
  "This conversation could not be found.": ["Dieses Gespräch wurde nicht gefunden.", "找不到这个对话。"],
  "This AI request is not available for retry.": ["Diese Anfrage kann nicht wiederholt werden.", "这条请求无法重试。"],
  "This message is already processing or completed. Reopen the conversation.": ["Diese Nachricht wird bereits bearbeitet oder ist fertig. Öffnen Sie das Gespräch erneut.", "这条消息正在处理或已经完成，请重新打开对话。"],
  "This message is already being retried.": ["Diese Nachricht wird bereits erneut versucht.", "这条消息已经在重试。"],
  "Your message could not be saved, so the AI request was not sent. Retry when storage is available.": ["Ihre Nachricht konnte nicht gespeichert werden und wurde deshalb nicht an die KI gesendet. Versuchen Sie es später erneut.", "消息没能保存，所以没有发给 AI。请稍后重试。"],
  "Your message could not be saved, so the AI request was not sent.": ["Ihre Nachricht konnte nicht gespeichert werden und wurde deshalb nicht an die KI gesendet.", "消息没能保存，所以没有发给 AI。"],
  "The email draft could not be saved. Retry to write it again.": ["Der E-Mail-Entwurf konnte nicht gespeichert werden. Versuchen Sie es erneut.", "邮件草稿没能保存，请重试。"],
  "The presentation could not be saved. Retry to create it again.": ["Die Präsentation konnte nicht gespeichert werden. Versuchen Sie es erneut.", "演示文稿没能保存，请重试。"],
  "The analysis could not be saved. Retry to run it again.": ["Die Auswertung konnte nicht gespeichert werden. Versuchen Sie es erneut.", "分析结果没能保存，请重试。"],
  "The document could not be saved. Retry to create it again.": ["Das Dokument konnte nicht gespeichert werden. Versuchen Sie es erneut.", "文档没能保存，请重试。"],
  "Select the invoice or receipt in Files so AIASK can read its authorized original and create the spreadsheet.": ["Wählen Sie die Rechnung oder den Beleg in Dateien aus, damit AIASK das Original lesen und die Tabelle erstellen kann.", "请在“文件”里选择发票或收据，AIASK 才能读取原件并制作表格。"],
  "I couldn't find that saved workbook. Open the conversation where it was created or name the workbook to retrieve.": ["Diese gespeicherte Tabelle wurde nicht gefunden. Öffnen Sie das Gespräch, in dem sie entstanden ist, oder nennen Sie ihren Namen.", "找不到这个已保存的表格。请打开生成它的对话，或说出表格名称。"],
  "Open the saved workbook in this conversation or ask for the previous workbook first.": ["Öffnen Sie zuerst die gespeicherte Tabelle in diesem Gespräch oder fragen Sie nach der vorherigen Tabelle.", "请先在这个对话里打开已保存的表格，或先要求取回上一个表格。"],
  "The requested planner records could not be verified. Please retry.": ["Die gewünschten Einträge aus dem Planer konnten nicht geprüft werden. Bitte versuchen Sie es erneut.", "无法确认所需的日程和待办，请重试。"],
  "The workbook version could not be saved. Retry to finish saving and make the download available.": ["Diese Version der Tabelle konnte nicht gespeichert werden. Versuchen Sie es erneut, um sie herunterladen zu können.", "这个版本的表格没能保存。请重试，保存后才能下载。"],

  // AI provider
  "Writing this email took too long. Your question was saved. Retry, or ask for a shorter email.": ["Das Schreiben der E-Mail hat zu lange gedauert. Ihre Frage ist gespeichert. Versuchen Sie es erneut oder bitten Sie um eine kürzere E-Mail.", "写邮件用时太长。你的问题已保存，可以重试，或要求写短一点。"],
  "DeepSeek could not complete the email. Your question was saved. Retry to continue.": ["DeepSeek konnte die E-Mail nicht fertigstellen. Ihre Frage ist gespeichert. Versuchen Sie es erneut.", "DeepSeek 没能写完邮件。你的问题已保存，请重试。"],
  "This analysis took too long. Your question was saved. Retry, or ask for one chart at a time.": ["Die Auswertung hat zu lange gedauert. Ihre Frage ist gespeichert. Versuchen Sie es erneut oder fragen Sie nach jeweils einem Diagramm.", "分析用时太长。你的问题已保存，可以重试，或一次只要一张图。"],
  "DeepSeek could not complete the analysis. Your question was saved. Retry to continue.": ["DeepSeek konnte die Auswertung nicht fertigstellen. Ihre Frage ist gespeichert. Versuchen Sie es erneut.", "DeepSeek 没能完成分析。你的问题已保存，请重试。"],
  "Writing this document took too long. Your question was saved. Retry, or ask for a shorter document.": ["Das Schreiben des Dokuments hat zu lange gedauert. Ihre Frage ist gespeichert. Versuchen Sie es erneut oder bitten Sie um ein kürzeres Dokument.", "编写文档用时太长。你的问题已保存，可以重试，或要求写短一点。"],
  "DeepSeek could not complete the document. Your question was saved. Retry to continue.": ["DeepSeek konnte das Dokument nicht fertigstellen. Ihre Frage ist gespeichert. Versuchen Sie es erneut.", "DeepSeek 没能完成文档。你的问题已保存，请重试。"],
  "DeepSeek could not complete the spreadsheet request. Your question was saved. Retry to continue.": ["DeepSeek konnte die Tabelle nicht fertigstellen. Ihre Frage ist gespeichert. Versuchen Sie es erneut.", "DeepSeek 没能完成表格。你的问题已保存，请重试。"],
  "The AI request took too long. Your question was saved and can be retried.": ["Die Anfrage hat zu lange gedauert. Ihre Frage ist gespeichert, Sie können es erneut versuchen.", "AI 用时太长。你的问题已保存，可以重试。"],
  "The AI provider is busy or has reached its usage limit. Your question was saved and can be retried.": ["Der KI-Anbieter ist ausgelastet oder hat sein Limit erreicht. Ihre Frage ist gespeichert, Sie können es erneut versuchen.", "AI 服务商繁忙或已达用量上限。你的问题已保存，可以重试。"],
  "The model provider account may need balance or quota. Your question was saved and can be retried later.": ["Beim KI-Anbieter fehlt möglicherweise Guthaben. Ihre Frage ist gespeichert, versuchen Sie es später erneut.", "AI 服务商账户可能余额不足。你的问题已保存，请稍后重试。"],
  "DeepSeek reached its answer-length limit before finishing. Try asking for a shorter answer or narrowing the records, then retry.": ["Die Antwort wurde zu lang und ist unvollständig. Bitten Sie um eine kürzere Antwort oder weniger Einträge.", "回答太长，没能写完。请要求简短一点，或缩小范围后重试。"],
  "DeepSeek's content filter stopped this response. Rephrase the question or ask about fewer records, then retry.": ["Der Inhaltsfilter von DeepSeek hat diese Antwort gestoppt. Formulieren Sie die Frage um und versuchen Sie es erneut.", "DeepSeek 的内容过滤拦下了这次回答。请换个说法后重试。"],
  "DeepSeek rejected this request. Your question was saved.": ["DeepSeek hat diese Anfrage abgelehnt. Ihre Frage ist gespeichert.", "DeepSeek 拒绝了这次请求。你的问题已保存。"],
  "DeepSeek is temporarily unavailable. Your question was saved and can be retried shortly.": ["DeepSeek ist vorübergehend nicht erreichbar. Ihre Frage ist gespeichert, versuchen Sie es gleich noch einmal.", "DeepSeek 暂时无法使用。你的问题已保存，请稍后重试。"],
  "The AI Partner could not complete this request. Your question was saved and can be retried.": ["Der KI-Partner konnte diese Anfrage nicht abschließen. Ihre Frage ist gespeichert, Sie können es erneut versuchen.", "AI 伙伴没能完成这次请求。你的问题已保存，可以重试。"],
  "Something went wrong while preparing the AI response. Your question was saved and can be retried.": ["Beim Erstellen der Antwort ist etwas schiefgegangen. Ihre Frage ist gespeichert, Sie können es erneut versuchen.", "准备回答时出了问题。你的问题已保存，可以重试。"],

  // Reading files
  "This private file is unavailable. Select it again in Files.": ["Diese private Datei ist nicht verfügbar. Wählen Sie sie in Dateien erneut aus.", "这个私人文件无法使用，请在“文件”里重新选择。"],
  "This private file is unavailable. Select it again.": ["Diese private Datei ist nicht verfügbar. Wählen Sie sie erneut aus.", "这个私人文件无法使用，请重新选择。"],
  "Select a file up to 10 MB.": ["Wählen Sie eine Datei bis 10 MB.", "请选择不超过 10 MB 的文件。"],
  "The file type or private storage path could not be verified.": ["Der Dateityp oder der Speicherort konnte nicht geprüft werden.", "无法确认文件类型或存放位置。"],
  "The original could not be read. Reopen the file and try again.": ["Das Original konnte nicht gelesen werden. Öffnen Sie die Datei erneut und versuchen Sie es noch einmal.", "无法读取原件，请重新打开文件后再试。"],
  "The original Office file could not be read safely. Reopen it and try again.": ["Die Office-Datei konnte nicht sicher gelesen werden. Öffnen Sie sie erneut und versuchen Sie es noch einmal.", "无法安全读取这个 Office 文件，请重新打开后再试。"],
  "The Office text exceeds the safe analysis limit.": ["Der Text der Office-Datei ist zu lang für die Auswertung.", "这个 Office 文件的文字太多，超出可分析的范围。"],
  "Could not render the original. Try a clear photo or an unlocked PDF. No visual analysis was performed.": ["Das Original konnte nicht dargestellt werden. Versuchen Sie es mit einem scharfen Foto oder einer PDF ohne Passwort. Es wurde nichts ausgewertet.", "无法显示原件。请换一张清晰的照片，或没有加密的 PDF。这次没有进行分析。"],
  "These images are too large to analyze together. Upload a smaller section.": ["Diese Bilder sind zusammen zu groß. Laden Sie einen kleineren Ausschnitt hoch.", "这些图片加起来太大，请上传小一点的部分。"],
  "DeepSeek returned an unreadable API response. Retry this message.": ["Die Antwort von DeepSeek war nicht lesbar. Versuchen Sie es erneut.", "DeepSeek 的回复无法读取，请重试。"],
  "DeepSeek declined this response. Try a different question.": ["DeepSeek hat die Antwort abgelehnt. Versuchen Sie es mit einer anderen Frage.", "DeepSeek 拒绝回答，请换个问题。"],
  "DeepSeek stopped before completing the response.": ["DeepSeek hat die Antwort nicht zu Ende geschrieben.", "DeepSeek 没有写完回答。"],
  "DeepSeek reached the output limit before completing the analysis. Retry analysis on the same file.": ["Die Auswertung wurde zu lang und ist unvollständig. Versuchen Sie es mit derselben Datei erneut.", "分析内容太长，没能完成。请用同一个文件重试。"],
  "DeepSeek returned an empty answer. Retry this message.": ["DeepSeek hat eine leere Antwort geliefert. Versuchen Sie es erneut.", "DeepSeek 返回了空的回答，请重试。"],
  "The returned document fields were incomplete or invalid. Retry the analysis.": ["Die ausgelesenen Angaben waren unvollständig oder ungültig. Versuchen Sie es erneut.", "读出的内容不完整或无效，请重试。"],
  "Document analysis timed out. Retry the same file.": ["Das Lesen hat zu lange gedauert. Versuchen Sie es mit derselben Datei erneut.", "读取文件用时太长，请用同一个文件重试。"],
  "The connection to DeepSeek failed. Retry this message.": ["Die Verbindung zu DeepSeek ist fehlgeschlagen. Versuchen Sie es erneut.", "无法连接 DeepSeek，请重试。"],
  "This legacy Word document cannot be reopened for analysis. Save it as .docx or PDF first.": ["Dieses alte Word-Format kann nicht gelesen werden. Speichern Sie die Datei zuerst als .docx oder PDF.", "无法读取旧版 Word 文件，请先另存为 .docx 或 PDF。"],
  "No readable text was found in the private Word document.": ["Im Word-Dokument wurde kein lesbarer Text gefunden.", "Word 文档里没有找到可读的文字。"],
  "No readable cell content was found in the private spreadsheet.": ["In der Tabelle wurde kein lesbarer Inhalt gefunden.", "表格里没有找到可读的内容。"],
  "A referenced document has been deleted or is no longer available to this account. Reopen it from Files before continuing.": ["Ein erwähntes Dokument wurde gelöscht oder ist für dieses Konto nicht mehr verfügbar. Öffnen Sie es erneut über Dateien.", "提到的文件已删除，或此账号无法再使用。请先从“文件”里重新打开。"],
  "I found more than one recent document that may match. Open the correct file in Files, or name the document you mean.": ["Es passen mehrere neuere Dokumente. Öffnen Sie das richtige in Dateien oder nennen Sie seinen Namen.", "有多个最近的文件可能符合。请在“文件”里打开正确的那个，或说出文件名称。"],

  // Created files and emails
  "Files created by AIASK are unavailable right now.": ["Die von AIASK erstellten Dateien sind gerade nicht verfügbar.", "暂时无法使用 AIASK 生成的文件。"],
  "This file could not be opened. Try again.": ["Diese Datei konnte nicht geöffnet werden. Versuchen Sie es erneut.", "无法打开这个文件，请再试一次。"],
  "The downloaded file was incomplete. Try again.": ["Die heruntergeladene Datei war unvollständig. Versuchen Sie es erneut.", "下载的文件不完整，请再试一次。"],
  "Sign in to download this document.": ["Melden Sie sich an, um dieses Dokument herunterzuladen.", "登录后才能下载这份文档。"],
  "Sign in to download this presentation.": ["Melden Sie sich an, um diese Präsentation herunterzuladen.", "登录后才能下载这份演示文稿。"],
  "Sign in to download this spreadsheet.": ["Melden Sie sich an, um diese Tabelle herunterzuladen.", "登录后才能下载这个表格。"],
  "This document is no longer available in the conversation.": ["Dieses Dokument ist im Gespräch nicht mehr verfügbar.", "这个对话里已经没有这份文档。"],
  "This presentation is no longer available in the conversation.": ["Diese Präsentation ist im Gespräch nicht mehr verfügbar.", "这个对话里已经没有这份演示文稿。"],
  "This spreadsheet is no longer available in the conversation.": ["Diese Tabelle ist im Gespräch nicht mehr verfügbar.", "这个对话里已经没有这个表格。"],
  "The document could not be prepared. Try again.": ["Das Dokument konnte nicht vorbereitet werden. Versuchen Sie es erneut.", "文档没能准备好，请再试一次。"],
  "The presentation could not be prepared. Try again.": ["Die Präsentation konnte nicht vorbereitet werden. Versuchen Sie es erneut.", "演示文稿没能准备好，请再试一次。"],
  "The private spreadsheet could not be generated. Try again.": ["Die Tabelle konnte nicht erstellt werden. Versuchen Sie es erneut.", "表格没能生成，请再试一次。"],
  "A source document is no longer available to this account.": ["Ein Quelldokument ist für dieses Konto nicht mehr verfügbar.", "此账号已无法使用其中一份来源文件。"],
};

/** Sentences with a value inside. $1 is the value; a value that is itself a known name is translated too. */
const PATTERNS: readonly (readonly [RegExp, string, string])[] = [
  [/^This event shares a start time with “(.+)”\. Review whether both events can fit\.$/, "Dieser Termin beginnt zur gleichen Zeit wie „$1“. Prüfen Sie, ob beide möglich sind.", "这个日程和“$1”的开始时间相同，请看看能否都参加。"],
  [/^This task is overdue \(due (.+)\)\. Review the next step\.$/, "Diese Aufgabe ist überfällig (fällig am $1). Prüfen Sie den nächsten Schritt.", "这项任务已过期（截止 $1），请看看下一步。"],
  [/^This task is due soon\. Review the next step\.$/, "Diese Aufgabe ist bald fällig. Prüfen Sie den nächsten Schritt.", "这项任务快到期了，请看看下一步。"],
  [/^This task is due (.+)\. Review the next step\.$/, "Diese Aufgabe ist am $1 fällig. Prüfen Sie den nächsten Schritt.", "这项任务 $1 到期，请看看下一步。"],
  [/^(.+) not included for this request$/, "$1: hier nicht einbezogen", "$1：这次没有使用"],
  [/^(.+) no longer available$/, "$1: nicht mehr verfügbar", "$1：已无法使用"],
  [/^(Notes|To-do|Calendar|Files|Proactive follow-up) unavailable$/, "$1: nicht verfügbar", "$1：暂时无法使用"],
  [/^No (.+) records found$/, "$1: keine Einträge gefunden", "$1：没有找到记录"],
  [/^(Notes|To-do|Calendar|Files|Proactive follow-up): (\d+); selection limited$/, "$1: $2 (Auswahl begrenzt)", "$1：$2（只选了一部分）"],
  [/^(Notes|To-do|Calendar|Files|Proactive follow-up): (\d+)$/, "$1: $2", "$1：$2"],
  [/^DeepSeek returned an incomplete response(?: \(.*\))?\. Your question was saved and can be retried\.$/, "Die Antwort von DeepSeek war unvollständig. Ihre Frage ist gespeichert, Sie können es erneut versuchen.", "DeepSeek 的回答不完整。你的问题已保存，可以重试。"],
];

/** The sentence in the language of the interface. */
export function phrase(text: string, locale: AppLocale): string {
  if (locale === "en") return text;
  const column = locale === "de" ? 0 : 1;
  if (Object.hasOwn(PHRASES, text)) return PHRASES[text][column];
  for (const [pattern, ...translations] of PATTERNS) {
    const found = pattern.exec(text);
    if (found) return translations[column].replace(/\$(\d)/g, (_, index: string) => writtenDate(phrase(found[Number(index)] ?? "", locale), locale));
  }
  // Errors about one of several files start with the name of the file.
  const split = text.lastIndexOf(": ");
  const reason = split > 0 ? text.slice(split + 2) : "";
  return Object.hasOwn(PHRASES, reason) ? `${text.slice(0, split)}: ${PHRASES[reason][column]}` : text;
}
