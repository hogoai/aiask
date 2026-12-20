"""Optional Playwright Chromium smoke test. Run against a local build on port 3173
with NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:3161 and a dummy publishable key.
LIVE_SMOKE=1 exercises the local production routes with mocked persistence and provider for 20 December 2026 in Berlin.
BRIEFING_SMOKE=1 checks the Workspace Daily Briefing with fixed Berlin dates.
Only simulated responses. Screenshots go in mock-screenshots in the working directory.
"""
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright
import time, threading, base64, json, datetime, os, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
os.makedirs('mock-screenshots', exist_ok=True)
os.chdir('mock-screenshots')
url = 'http://127.0.0.1:3173'
owner = str(uuid.uuid4())
user = {'id': owner, 'email': 'sample@example.invalid', 'role': 'authenticated', 'aud': 'authenticated', 'user_metadata': {}, 'app_metadata': {}}

conversations = {}
live = []
workflow = {'version': 0, 'state': None}
calendar_question = "这个月我还有哪些日程？"
analysis_question = "Help me plan this month with my calendar and tasks"

def appointment(day, title):
    date = today[:8] + str(day)
    return dict(id=str(uuid.uuid4()), workspace_id=owner, title=title, task_id=None, source_document_id=None,
        idea_id=None, notes="", priority=None, created_at=stamp, updated_at=stamp, version=1,
        starts_at=date+"T08:00:00Z", source_local_date=date, source_local_time="09:00",
        timezone_name="Europe/Berlin", schedule_resolution_status="resolved")


class Mock(BaseHTTPRequestHandler):

    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-type', 'application/json')
        self.end_headers()
        data = [] if self.path.startswith('/rest/') else user
        if self.path.startswith('/rest/v1/ai_conversations?'):
            data = [item for key, item in conversations.items() if key in self.path]
        if self.path.startswith('/rest/v1/workspaces?'):
            data = [dict(id=owner, name="Test", kind="personal", owner_id=owner, created_at=stamp)]
        if self.path.startswith('/rest/v1/workspace_members?'):
            data = [dict(workspace_id=owner, role="owner")]
        if self.path.startswith('/rest/v1/calendar_events?'):
            data = live
        if self.path.startswith('/rest/v1/tasks?'):
            data = [dict(id=str(uuid.uuid4()), title=t, workspace_id=owner, description="", due_at=None, due_date=today,
                status="open", priority="attention", remind_at=None, reminded_at=None, reminder_pending=False,
                completed_at=None, idea_id=None, source_document_id=None, origin_conversation_id=None, version=1,
                created_at=stamp, updated_at=stamp) for t in ["Book tickets","Check train times","Pack","Check hotel","Prepare slides"]]
        self.wfile.write(json.dumps(data).encode())

    def do_PUT(self):
        payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        user['user_metadata'].update(payload['data'])
        self.do_GET()

    def do_POST(self):
        payload = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))) or b'{}')
        identifier = str(uuid.uuid4())
        if self.path.startswith('/rest/v1/ai_conversations?') and self.command == 'POST':
            conversations[identifier] = {**payload, 'id': identifier}
        self.send_response(200)
        self.send_header('Content-type', 'application/json')
        self.end_headers()
        result = {'id':identifier}
        if self.path == '/responses':
            assert "Berlin trip" in str(payload['input']) and "Book tickets" in str(payload['input'])
            result = dict(output=[dict(type="message",content=[dict(type="output_text",text="Book tickets and check train times first. Keep 22 December free for Berlin and 26 December for Prague. Prepare slides before travelling.")])])
        self.wfile.write(json.dumps(result).encode())

    do_PATCH = do_POST

    def log_message(self, *a):
        pass
server = ThreadingHTTPServer(('127.0.0.1', 3161), Mock)
threading.Thread(target=server.serve_forever, daemon=True).start()

def encode(x):
    return base64.urlsafe_b64encode(json.dumps(x).encode()).decode().rstrip('=')
expiry = int(time.time()) + 3600
session = {'access_token': encode({'alg': 'HS256', 'typ': 'JWT'}) + '.' + encode({'exp': expiry, 'sub': owner, 'role': 'authenticated'}) + '.dGVzdA', 'refresh_token': 'local-fixture', 'expires_at': expiry, 'user': user, 'token_type': 'bearer'}
now = datetime.datetime.now(datetime.timezone.utc)
stamp = now.isoformat()
today = stamp[:10]
cid = str(uuid.uuid4())

def record(title):
    return dict(id=str(uuid.uuid4()), workspaceId=owner, createdAt=stamp, updatedAt=stamp, version=1, title=title, priority='onTrack', description='')
tasks = [dict(**record(t), status='open', dueDate=today if i == 0 else None) for i, t in enumerate(['Send the revised proposal', 'Outline agenda', 'Prepare slides', 'Review notes'])]
events = [dict(**record(t), scheduledDate=today, scheduledTime=h, timezoneName=None, taskId=None, sourceDocumentId=None, ideaId=None, startsAt=None, sourceLocalDate=None, sourceLocalTime=None, scheduleResolutionStatus='resolved') for t, h in [('Team meeting', '10:00'), ('Supplier call', '14:00')]]
notes = [dict(id=str(uuid.uuid4()), text=t, createdAt=stamp) for t in ['Call recap', 'Budget', 'Launch timeline']]
recent = [dict(id=cid, title=t, updatedAt=stamp, partnerRole='planner') for t in ['Prepare for the project review', 'Outline the workshop agenda', 'Compare supplier proposals']]
calls = []
patches = []

introductions = {390: '你能为我做些哪些事情？', 820: 'Was kannst du für mich machen?', 1440: 'What are you capable of?'}
attempts = []
proposals = {
    'Schedule the appointment in this letter.': ('event', '2031-04-21', 'The letter confirms **21 April 2031 at 10:30**. Review the event before saving.'),
    'Erinnere mich an die Antwort.': ('reminder', '2031-04-20', 'Bitte prüfe die Erinnerungszeit.'),
    '创建一个跟进任务': ('task', '2031-04-19', '请确认跟进任务。'),
    'Record this past event.': ('event', '2026-04-21', 'This date is in the past. Check the original year.'),
}

def mock(r):
    path = r.request.url.split('?')[0].split('/api/')[-1]
    if 'auth/v1/logout' in path:
        return r.fulfill(json={})
    if '/storage/v1/object/list/' in path:
        return r.fulfill(json=[])
    if 'auth/v1/user' in path:
        return r.fulfill(json=user)
    if '/storage/v1/object/' in path:
        return r.fulfill(json={'Key': 'sample'})
    if 'rest/v1/documents' in path:
        return r.fulfill(json=r.request.post_data_json if r.request.method == 'POST' else [])
    if r.request.method == 'POST' and path.startswith('ai/conversations/'):
        assert r.request.post_data_json['action'] == 'retry_save'
        return r.fulfill(json={'saved': True})
    if '/api/' not in r.request.url:
        return r.continue_()
    if path == 'workspace/proactive-state':
        assert r.request.headers.get('x-aiask-account') in [None, owner]
        if r.request.method == 'GET':
            return r.fulfill(json=workflow)
        if r.request.method == 'PUT':
            payload = r.request.post_data_json
            assert payload['expectedUserId'] == owner
            if payload['expectedVersion'] != workflow['version']:
                return r.fulfill(status=409, json={'error': {'code': 'workflow_version_conflict'}})
            workflow['version'] += 1
            workflow['state'] = payload['state']
            return r.fulfill(json=workflow)
        return r.fulfill(status=405, json={})
    if os.getenv('BRIEFING_SMOKE') and path in ['workspace/calendar', 'workspace/tasks']:
        assert r.request.headers['x-aiask-account'] == owner
        if path == 'workspace/calendar' and calendar_failed:
            return r.fulfill(status=503, json={'error': {'message': 'Calendar unavailable.'}})
    if path.startswith('workspace/tasks/') and r.request.method == 'PATCH':
        req = r.request.post_data_json
        item = next((t for t in tasks if t['id'] == path.split('/')[-1]))
        assert item['version'] == req['expectedVersion']
        item.update(req['changes'])
        item['version'] += 1
        patches.append(req['changes'])
        return r.fulfill(json={'task': item})
    if path == 'workspace/calendar' and r.request.method == 'POST':
        req = r.request.post_data_json
        assert req['expectedUserId'] == owner
        if os.getenv("LIVE_SMOKE"):
            assert req['event']['title'] == 'Museum visit' and req['event']['scheduledDate'] == today[:8]+'23'
            live.append(appointment(23,req['event']['title']))
            return r.fulfill(json={'event': {**events[0], **req['event'], 'id': live[-1]['id']}})
        attempts.append(req['event'])
        if len(attempts) == 1:
            return r.fulfill(status=503, json={})
        return r.fulfill(json={'event': {**events[0], **req['event'], 'id': str(uuid.uuid4())}})
    if path == 'workspace/tasks' and r.request.method == 'POST':
        assert r.request.headers['x-aiask-account'] == owner
        task = r.request.post_data_json['task']
        item = {**record(task['title']), **task}
        tasks.append(item)
        return r.fulfill(json={'task': item})
    if path == 'workspace/ideas' and r.request.method == 'POST':
        note = r.request.post_data_json['note']
        notes.append(note)
        return r.fulfill(json={'note': note})
    if path == 'ai/access': return r.continue_()
    if path == 'ai/run':
        data = r.request.post_data_json
        if data['userMessage'] == 'Add Museum visit to my calendar':
            return r.fulfill(json=dict(partnerRole=data['partnerRole'],conversationId=data['conversationId'],
                userMessageId=data['requestId'],saved=True,answer="Review the event before saving.",
                response=dict(content="Review the event before saving.",summary="Review"),
                proposal=dict(kind="event",title="Museum visit",description="",basis="user",time="09:00",
                    date=today[:8]+"23",issue="",receipt="",deadline="",relative="")))
        if data['userMessage'] in introductions.values() or data['userMessage'] in [calendar_question, analysis_question]:
            # Exercise the production route and registry against the local session fixture.
            return r.continue_()
        calls.append(data)
        if data['userMessage'] == 'Retry test' and sum((x['userMessage'] == 'Retry test' for x in calls)) == 1:
            return r.fulfill(status=503, json={})
        if data.get('mode'):
            answer = 'Start with the **decision** you need. Then add a short note on cost, timing and the trade-off for each option.'
        else:
            answer = 'Here’s a **30-minute plan** for your review.\n\n1. **5 min** — Agree on the decision you need.\n2. **15 min** — Compare the two proposals.\n3. **10 min** — Confirm the owner and next step.\n\nRead back the decision.'
        body = dict(partnerRole=data['partnerRole'], conversationId=cid, userMessageId=data['requestId'], saved=data['userMessage'] != 'Save test', response=dict(content=answer, summary=answer))
        if data.get('mode'):
            body.update(answer=answer)
        else:
            body.update(result=dict(perspective=answer, questions=['Which option?'], risks=['Timing'], opportunities=['Clarity'], nextStep='Prepare a brief.', uncertainty=['Attendance']))
        if data['userMessage'] in proposals:
            kind, day, answer = proposals[data['userMessage']]
            assert r.request.headers['x-aiask-zone'] == 'Europe/Berlin'
            assert r.request.headers['x-aiask-home'] == '1'
            body['result']['perspective'] = answer
            body['response'] = dict(content=answer, summary=answer)
            body['proposal'] = dict(kind=kind, title='Workshop appointment' if kind == 'event' else 'Review the letter',
                date=day, time='' if kind == 'task' else '10:30', basis='source' if kind == 'event' else 'proposed',
                issue='', receipt='', relative='', deadline='', description='Prepare the requested documents.')
        if data['userMessage'].startswith('Suggest one preparation task for'):
            body['response'] = dict(content='Check the train times and confirm the departure plan before the Berlin trip.', summary='Review the departure plan.')
            body['result']['perspective'] = body['response']['content']
            body['proposal'] = dict(kind='task', title='Check train times', date='2026-12-21', time='', basis='proposed',
                issue='', receipt='', relative='', deadline='', description='Confirm the departure plan before the Berlin trip.')
        return r.fulfill(json=body)
    if path == 'ai/conversations/' + cid:
        return r.fulfill(json={'conversation': dict(recent[0], messages=[dict(kind='idea', role='user', content='Original message', metadata={}), dict(kind='structured_response', role='assistant', content='Restored reply', metadata={})])})
    fixtures = {'workspace/tasks': dict(tasks=tasks), 'workspace/calendar': dict(events=events), 'workspace/ideas': dict(notes=notes, userId=owner, complete=True), 'ai/conversations': dict(conversations=recent)}
    return r.fulfill(json=fixtures.get(path, {}), status=200 if path in fixtures else 503)
with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
    for width, height in [(390, 844), (820, 1080), (1440, 1000)]:
        tasks[0].update(status='open', remindAt=None, remindedAt=None, reminderPending=False)
        ctx = b.new_context(viewport={'width': width, 'height': height}, locale='zh-CN', timezone_id='Europe/Berlin', permissions=['notifications'])
        ctx.add_cookies([dict(name='sb-127-auth-token', value='base64-' + encode(session), url=url)])
        ctx.add_init_script('window.notified = 0;\n    window.Notification = new Proxy(Notification, {construct(target, args) {\n      const notification = new target(...args);\n      window.notified++;\n      return notification;\n    }});')
        p = ctx.new_page()
        p.set_default_timeout(12000)
        errors = []
        p.on('pageerror', lambda e: errors.append(str(e)))
        p.route('**/*', mock)

        def button(n):
            return p.get_by_role('button', name=n, exact=True)

        def link(n):
            return p.get_by_role('link', name=n, exact=True)

        def nav(n):
            return p.locator('.app-nav').get_by_text(n, exact=True)

        def snap(name):
            p.evaluate('document.fonts.ready')
            assert p.locator('.app-nav').count() == 1
            assert p.locator('.app-header').count() == 1
            p.evaluate('window.scrollTo({top:0,behavior:"instant"})')
            p.screenshot(animations='disabled', path=f'sample-{name}-{width}.png')
            assert p.evaluate('document.documentElement.scrollWidth <= innerWidth'), (name, p.evaluate('document.documentElement.scrollWidth'))

        def back(logo=False):
            if logo:
                link('AIASK home').click()
            else:
                nav('Home').click()
            p.wait_for_url(url + '/home')
            p.locator('.ch-box').wait_for()
        if os.getenv('PROACTIVE_SMOKE'):
            user['user_metadata'].clear()
            user['user_metadata']['aiask_workspace_access_v1'] = True
            workflow.update(version=0, state=None)
            p.clock.set_fixed_time(datetime.datetime(2026, 12, 20, 12, tzinfo=ZoneInfo('Europe/Berlin')))
            tasks[:] = [
                {**record('Past due report'), 'status': 'open', 'priority': 'urgent', 'dueDate': '2026-12-10', 'remindAt': None, 'remindedAt': None, 'reminderPending': False, 'completedAt': None, 'ideaId': None, 'sourceDocumentId': None, 'originConversationId': None},
                {**record('Store payment'), 'status': 'open', 'priority': 'onTrack', 'dueDate': '2026-12-21', 'remindAt': None, 'remindedAt': None, 'reminderPending': False, 'completedAt': None, 'ideaId': None, 'sourceDocumentId': None, 'originConversationId': None},
                {**record('Completed expense report'), 'status': 'done', 'priority': 'onTrack', 'dueDate': '2026-12-10', 'remindAt': None, 'remindedAt': None, 'reminderPending': False, 'completedAt': stamp, 'ideaId': None, 'sourceDocumentId': None, 'originConversationId': None},
                {**record('Linked preparation'), 'status': 'open', 'priority': 'onTrack', 'dueDate': '2026-12-22', 'remindAt': None, 'remindedAt': None, 'reminderPending': False, 'completedAt': None, 'ideaId': None, 'sourceDocumentId': None, 'originConversationId': None},
            ]
            def proactive_event(identifier, title, day, hour=None, resolution='resolved', priority='onTrack', task_id=None):
                date = '2026-12-' + str(day).zfill(2)
                return dict(id=identifier, workspaceId=owner, title=title, description=title, scheduledDate=date, scheduledTime=hour,
                    timezoneName='Europe/Berlin', scheduleResolutionStatus=resolution, taskId=task_id, ideaId=None, sourceDocumentId=None,
                    createdAt=stamp, updatedAt=stamp, version=1, priority=priority, startsAt=None, sourceLocalDate=date, sourceLocalTime=hour)
            events[:] = [
                proactive_event('berlin-trip', 'Berlin trip', 22, resolution='needs_review', priority='urgent'),
                proactive_event('linked-event', 'Linked preparation', 22, '09:00', task_id=tasks[3]['id']),
                proactive_event('workshop-a', 'Workshop A', 23, '10:00'),
                proactive_event('workshop-b', 'Workshop B', 23, '10:00'),
                proactive_event('prague-trip', 'Prague trip', 26, '09:00'),
            ]
            notes[:] = [
                dict(id='idea-follow-up', text='Plan the winter workshop', status='In progress', type='Idea', nextStep='', createdAt='2026-12-01T10:00:00.000Z', updatedAt='2026-12-01T10:00:00.000Z'),
                dict(id='ordinary-note', text='A note without a next step', status='Saved', type='Quick Note', createdAt='2026-12-19T10:00:00.000Z', updatedAt='2026-12-19T10:00:00.000Z'),
            ]
            def proactive_snap(name, full_page=False, selector=None):
                p.evaluate("""(selector) => {
                  if (!document.querySelector('#mock-data-ribbon-style')) {
                    const style = document.createElement('style'); style.id = 'mock-data-ribbon-style';
                    style.textContent = '.mock-data-ribbon{position:fixed;right:10px;bottom:10px;z-index:99999;background:#3e337c;color:#fff;border-radius:999px;padding:6px 10px;font:600 10px/1.2 Arial,sans-serif;letter-spacing:.04em;box-shadow:0 2px 8px #0003}.mock-data-crop-label{display:inline-block;margin:0 0 8px;background:#3e337c;color:#fff;border-radius:999px;padding:5px 9px;font:600 10px/1.2 Arial,sans-serif;letter-spacing:.04em}';
                    document.head.append(style);
                  }
                  if (selector) {
                    const root = document.querySelector(selector);
                    if (root && !root.querySelector('.mock-data-crop-label')) {
                      const label = document.createElement('span'); label.className = 'mock-data-crop-label';
                      label.textContent = 'MOCK DATA · SYNTHETIC ACCOUNT'; root.prepend(label);
                    }
                  } else if (!document.querySelector('.mock-data-ribbon')) {
                    const label = document.createElement('div'); label.className = 'mock-data-ribbon';
                    label.textContent = 'MOCK DATA · SYNTHETIC ACCOUNT'; document.body.append(label);
                  }
                }""", selector)
                if selector:
                    if p.locator('.app-nav').count():
                        p.locator('.app-nav').evaluate('(nav) => nav.remove()')
                    p.locator(selector).first.screenshot(animations='disabled', path=f'proactive-{name}-{width}.png')
                else:
                    p.evaluate('window.scrollTo({top:0,behavior:"instant"})')
                    p.screenshot(animations='disabled', full_page=full_page, path=f'proactive-{name}-{width}.png')
                assert p.evaluate('document.documentElement.scrollWidth <= innerWidth'), (name, p.evaluate('document.documentElement.scrollWidth'))
            p.goto(url + '/home')
            if os.getenv('PROACTIVE_SMOKE'):
                p.wait_for_timeout(1000)
            p.locator('.ch-for-you').wait_for()
            p.locator('.proactive-insight-card').filter(has_text='Berlin trip').wait_for()
            p.locator('.ch-for-you').wait_for()
            assert p.locator('.ch-for-you .proactive-insight-card').count() <= 3
            proactive_snap('home-first-screen')
            proactive_snap('home-for-you', selector='.ch-for-you')
            if width == 390:
                berlin = p.locator('.ch-for-you .proactive-insight-card').filter(has_text='Berlin trip')
                berlin.get_by_role('button', name='Add preparation task').click()
                p.locator('.ch-plan').wait_for()
                p.locator('.ch-plan').get_by_text('Check train times', exact=False).wait_for()
                proactive_snap('suggested-preparation-task', selector='.ch-plan')
                p.get_by_role('button', name='New conversation').click()
                p.locator('.ch-for-you').wait_for()
                p.locator('.ch-for-you .proactive-insight-card').filter(has_text='Berlin trip').get_by_role('button', name='Discuss').click()
                p.locator('.ch-answer').last.wait_for()
                proactive_snap('ai-partner-discussion')
            p.goto(url + '/workspace')
            p.locator('.proactive-panel').wait_for()
            p.locator('.proactive-insight-card').filter(has_text='Berlin trip').wait_for()
            assert p.locator('.proactive-insight-card').filter(has_text='Past due report').count() == 1
            assert p.locator('.proactive-insight-card').filter(has_text='Completed expense report').count() == 0
            assert p.locator('.proactive-insight-card').filter(has_text='ordinary-note').count() == 0
            proactive_snap('workspace-insights', selector='.proactive-panel')
            if width == 390:
                p.locator('.daily-check-in').scroll_into_view_if_needed()
                soon = p.locator('.daily-check-in-group').filter(has_text='Next three days')
                assert soon.get_by_text('Store payment', exact=False).count() == 1
                assert soon.get_by_text('Berlin trip', exact=False).count() == 1
                assert soon.get_by_text('Linked preparation', exact=False).count() == 1, 'linked task and Calendar event must appear once'
                assert soon.get_by_text('Prague trip', exact=False).count() == 0
                proactive_snap('daily-briefing-calendar-and-todo', selector='.daily-check-in')
                p.locator('.proactive-insight-card').filter(has_text='Berlin trip').get_by_role('button', name='Snooze insight: Berlin trip').click()
                later = p.locator('.proactive-snoozed')
                later.locator('summary').click()
                later.get_by_text('Berlin trip', exact=False).wait_for()
                proactive_snap('snoozed-insight', selector='.proactive-panel')
                p.locator('.proactive-insight-card').filter(has_text='Past due report').get_by_role('button', name='Dismiss insight: Past due report').click()
                p.locator('.proactive-insight-card').filter(has_text='Past due report').wait_for(state='hidden')
                assert p.locator('.proactive-insight-card').filter(has_text='Past due report').count() == 0
                proactive_snap('dismissed-insight', selector='.proactive-panel')
            tasks[:] = [dict(tasks[0], status='done', completedAt=stamp), dict(tasks[2])]
            events[:] = [proactive_event('prague-trip', 'Prague trip', 26, '09:00')]
            notes[:] = [dict(notes[1])]
            p.goto(url + '/home')
            p.locator('.ch-box').wait_for()
            p.wait_for_timeout(600)
            assert p.locator('.ch-for-you').count() == 0
            proactive_snap('home-no-insights')
            assert not errors, errors
            ctx.close()
            print(width, 'Proactive insights PASS (mock account)', flush=True)
            continue
        if os.getenv('BRIEFING_SMOKE'):
            user['user_metadata']['aiask_workspace_access_v1'] = False
            calendar_failed = False
            p.clock.set_fixed_time(datetime.datetime(2026, 12, 20, 12, tzinfo=ZoneInfo('Europe/Berlin')))
            tasks[:] = [dict(**record('Store payment'), status='open', dueDate='2026-12-21'),
                        dict(**record('Finished'), status='done', dueDate='2026-12-22')]
            def trip(day, title, hour=None):
                date = '2026-12-' + str(day)
                return dict(**record(title), scheduledDate=date, scheduledTime=hour, timezoneName='Europe/Berlin',
                            taskId=None, sourceDocumentId=None, ideaId=None, startsAt=None, sourceLocalDate=date,
                            sourceLocalTime=hour, scheduleResolutionStatus='needs_review')
            events[:] = [trip(20, 'Team meeting', '14:00'), trip(22, 'Berlin trip'), trip(26, 'Prague trip', '09:00')]
            p.goto(url + '/workspace')
            panel = p.locator('.daily-check-in')
            soon = panel.locator('.daily-check-in-group').filter(has_text='Next three days')
            def check(names, screenshot):
                from playwright.sync_api import expect
                expect(soon.locator('strong')).to_have_text(names)
                expect(panel.get_by_text('Team meeting', exact=True).first).to_be_visible()
                assert 'Cloud workspace' in panel.inner_text() and 'in this browser' not in panel.inner_text()
                assert p.evaluate('document.documentElement.scrollWidth <= innerWidth')
                panel.evaluate("node => node.scrollIntoView({block:'center',behavior:'instant'})")
                panel.screenshot(animations='disabled', path=f'briefing-{screenshot}-{width}.png')
            check(['Store payment', 'Berlin trip'], 'initial')
            assert 'To-do' in soon.inner_text() and 'Calendar' in soon.inner_text()
            def refresh():
                with p.expect_response('**/api/workspace/calendar'):
                    p.evaluate("window.dispatchEvent(new Event('focus'))")
            events.append(trip(23, 'Museum visit', '15:00'))
            refresh()
            check(['Store payment', 'Berlin trip', 'Museum visit'], 'created')
            events[-1].update(title='Updated visit',scheduledDate='2026-12-21',sourceLocalDate='2026-12-21')
            refresh()
            check(['Store payment','Updated visit','Berlin trip'], 'edited')
            events.pop()
            refresh()
            check(['Store payment','Berlin trip'], 'deleted')
            calendar_failed = True
            refresh()
            panel.get_by_text('Could not load Calendar.', exact=False).wait_for()
            assert 'Store payment' in soon.inner_text() and 'Berlin trip' not in soon.inner_text()
            panel.evaluate("node => node.scrollIntoView({block:'center',behavior:'instant'})")
            panel.screenshot(path=f'briefing-failure-{width}.png')
            calendar_failed = False
            events.clear()
            refresh()
            panel.get_by_text('Could not load Calendar.',exact=False).wait_for(state='hidden')
            panel.locator('.daily-check-in-group').filter(has_text='Calendar events today').get_by_text('None in the available records.').wait_for()
            assert not calls and not errors, errors
            ctx.close()
            print(width, 'Daily Briefing PASS', flush=True)
            continue
        user['user_metadata'].clear()
        p.goto(url + '/home')
        button('Allow access').wait_for()
        snap('disclosure')
        button('Allow access').click()
        button('Allow access').wait_for(state='hidden')
        p.reload()
        p.locator('.ch-recent').first.wait_for()
        assert link('AIASK home').get_attribute('href') == '/home'
        snap('home')
        if os.getenv("LIVE_SMOKE"):
            live[:] = [appointment(10,'Past'),appointment(11,'Past'),appointment(22,'Berlin trip'),appointment(26,'Prague trip')]
            field = p.locator('.ch-box textarea')
            def ask_live(question, expected, name):
                field.fill(question)
                with p.expect_response('**/api/ai/run') as response:
                    button('Send').click()
                result = response.value.json()
                assert response.value.ok and expected in result['answer'], result.get('error')
                p.locator('.ch-answer').last.get_by_text(expected,exact=False).first.wait_for()
                snap(name)
            ask_live(calendar_question,'Berlin trip','calendar')
            field.fill('Add Museum visit to my calendar')
            button('Send').click()
            button('Confirm & Save').wait_for()
            assert len(live) == 4
            button('Confirm & Save').click()
            p.get_by_text('Calendar event saved',exact=False).wait_for()
            assert len(live) == 5
            snap('confirmed')
            nav('Notes').click()
            p.wait_for_url('**/*view=inbox*')
            back()
            ask_live(calendar_question,'Museum visit','updated')
            live[-1]['title'] = 'Edited museum visit'
            ask_live(calendar_question,'Edited museum visit','edited')
            live.pop()
            ask_live(calendar_question,'Prague trip','deleted')
            assert 'useum visit' not in p.locator('.ch-answer').last.inner_text()
            ask_live(analysis_question,'Book tickets','combined')
            p.goto(url+'/settings')
            button('Revoke access').wait_for()
            snap('settings')
            button('Revoke access').click()
            button('Allow access').wait_for()
            back()
            ask_live(calendar_question,'Settings','revoked')
            button('New conversation').click()
            field.fill(introductions[width])
            button('Send').click()
            p.locator('.ch-answer').get_by_text('Writing & Translation',exact=True).first.wait_for()
            p.locator('.ch-feed').evaluate('(feed) => feed.scrollTop = 0')
            snap('introduction')
            p.locator('.ch-answer').screenshot(path=f'sample-full-introduction-{width}.png')
            assert not errors, errors
            ctx.close()
            print(width, "PASS", flush=True)
            continue
        for module, heading in [('Notes', 'Notes & Ideas'), ('Files', 'Letters & Documents'), ('Calendar', 'Calendar'), ('To-do', 'To-do'), ('Workspace', 'My Workspace')]:
            print(width, module, flush=True)
            if module in ['Calendar', 'To-do']:
                nav('Planner').click()
                p.locator('dialog[open]').get_by_text(module, exact=True).click()
            else:
                nav(module).click()
            p.locator('h1').filter(has_text=heading).first.wait_for()
            if module == 'Notes':
                p.locator('#idea-inbox-capture').wait_for()
            if module == 'Workspace':
                p.locator('.workspace-rail-nav').get_by_text('Conversations', exact=True).click()
            if module == 'Workspace':
                p.locator('.conversation-record').first.wait_for()
            if module == 'Notes':
                assert not p.get_by_text('Photos could not be loaded.').count()
            if module == 'To-do':
                future = (now + datetime.timedelta(days=1)).astimezone(ZoneInfo('Europe/Berlin')).strftime('%Y-%m-%dT%H:%M')
                p.locator('#todo-title').fill('Review letter')
                p.locator('#todo-reminder').fill(future)
                button('Add to-do').click()
                p.get_by_text('Review letter', exact=True).first.wait_for()
                assert tasks[-1]['remindAt'].startswith((now + datetime.timedelta(days=1)).strftime('%Y-%m-%dT%H:%M'))
            snap(module.lower())
            back(module in ['Notes', 'Workspace'])
        button('Menu').click()
        snap('menu')
        link('Conversations').click()
        p.locator('.conversation-record').first.wait_for()
        back()
        for item in ['Settings · Data & Privacy']:
            button('Menu').click()
            link(item).click()
            p.wait_for_url(url + '/settings')
            back()
        button('Capture').click()
        link('Quick Capture').click()
        p.locator('.capture-modal').wait_for()
        modal = p.locator('.capture-modal')
        modal.locator('textarea').fill('Keep the original letter')
        assert not modal.locator('select').count()
        snap('capture')
        count = len(calls)
        modal.locator('input[aria-label="Gallery"]').set_input_files(f'sample-home-{width}.png')
        modal.locator('img').wait_for()
        snap('photo')
        button('Remove image').click()
        modal.locator('input[aria-label="File"]').set_input_files(dict(name='letter.pdf', mimeType='application/pdf', buffer=b'bad'))
        button('Save file').click()
        modal.get_by_role('alert').wait_for()
        assert not modal.get_by_text('Document saved to Files.').count()
        button('Remove file').click()
        modal.locator('input[aria-label="File"]').set_input_files(dict(name='letter.pdf', mimeType='application/pdf', buffer=b'%PDF-1.7 sample'))
        button('Save file').click()
        modal.get_by_text('Document saved to Files.').wait_for()
        for text, photo in [('A short note', False), ('', True), ('Both', True)]:
            modal.locator('textarea').fill(text)
            if photo:
                modal.locator('input[aria-label="Photo"]').set_input_files(f'sample-home-{width}.png')
                modal.locator('img').wait_for()
            modal.get_by_role('button', name='Save note').click()
            modal.get_by_text('Note saved.', exact=True).wait_for()
            assert notes[-1]['text'] == (text or 'Photo note')
        assert len(calls) == count
        p.locator('.capture-modal .modal-close').click()
        p.wait_for_url(url + '/home')
        p.locator('.ch-box textarea').fill('Help me plan a project review.')
        button('Send').click()
        p.locator('.ch-answer').wait_for()
        details = p.locator('.ch-answer details')
        details.locator('summary').click()
        assert p.locator('.ch-answer').inner_text().count('30-minute plan') == 1
        assert 'Questions to explore' in details.inner_text()
        assert 'Perspective' not in details.inner_text()
        snap('analysis')
        details.locator('summary').click()
        snap('conversation')
        field = p.locator('.ch-box textarea')
        short = field.bounding_box()['height']
        field.fill('line\n' * 15)
        assert short < field.bounding_box()['height'] <= 132
        field.fill('Draft for review 明天')
        assert field.bounding_box()['height'] == short
        with p.expect_file_chooser() as f:
            button('Attach file').click()
        f.value.set_files(f'sample-home-{width}.png')
        p.locator('.ch-file').wait_for()
        n = len(calls)
        nav('Notes').click()
        p.locator('#idea-inbox-capture').wait_for()
        back()
        assert p.locator('.ch-box textarea').input_value() == 'Draft for review 明天'
        assert p.locator('.ch-file').is_visible() and p.locator('.ch-answer').is_visible() and (len(calls) == n)
        snap('resume')
        if width < 1000:
            p.locator('.ch-box textarea').focus()
            p.set_viewport_size(dict(width=width, height=430))
            assert button('Send').bounding_box()['y'] + 40 <= 430
            assert p.locator('.app-nav').bounding_box()['y'] >= button('Send').bounding_box()['y'] + 40
            p.screenshot(animations='disabled', path=f'sample-small-viewport-{width}.png')
            p.set_viewport_size(dict(width=width, height=height))
            p.evaluate("() => { Object.defineProperty(visualViewport,'height',{configurable:true,value:390}); visualViewport.dispatchEvent(new Event('resize')); }")
            assert not p.locator('.app-nav').is_visible()
            assert button('Send').bounding_box()['y'] + 40 <= 390
            p.evaluate("() => { delete visualViewport.height; visualViewport.dispatchEvent(new Event('resize')); }")
            assert p.locator('.app-nav').is_visible()
        p.locator('.ch-file').click()
        button('Send').click()
        p.locator('.ch-answer').nth(1).wait_for()
        assert calls[-1]['conversationId'] == cid and calls[-1]['mode'] == 'follow_up'
        button('New conversation').click()
        print(width, 'Registry', flush=True)
        field.fill(introductions[width])
        with p.expect_response('**/api/ai/run') as resp:
            button('Send').click()
        assert resp.value.ok, resp.value.status
        assert resp.value.json()['model'] == 'aiask-registry'
        p.locator('.ch-answer').get_by_text('Writing & Translation', exact=True).first.wait_for()
        assert not p.locator('.ch-plan').count()
        p.locator('.ch-feed').evaluate('(feed) => feed.scrollTop = 0')
        snap('introduction')
        original = resp.value.json()['result']['perspective']
        for iteration in range(1, 10):
            field.fill(introductions[width])
            with p.expect_response('**/api/ai/run') as repeated:
                button('Send').click()
            assert repeated.value.ok, repeated.value.status
            assert repeated.value.json()['answer'] == original
            p.locator('.ch-answer').nth(iteration).wait_for()
        assert not p.locator('.ch-answer details').count()
        assert p.locator('.ch-answer').count() == 10
        assert not p.locator('.ch-plan').count()
        print(width, '10 identical complete introductions', flush=True)
        button('New conversation').click()
        print(width, 'Action previews', flush=True)
        for question, (kind, day, _) in proposals.items():
            field.fill(question)
            if day == '2031-04-21':
                with p.expect_file_chooser() as picker:
                    button('Attach file').click()
                picker.value.set_files(dict(name='Workshop.pdf', mimeType='application/pdf', buffer=b'%PDF-1.7 synthetic workshop invitation'))
                p.locator('.ch-file').wait_for()
            button('Send').click()
            if day == '2031-04-21':
                button('Share and send').click()
            card = p.locator('.ch-plan')
            card.wait_for()
            confirm = button('Confirm & Save')
            snap('plan-' + ('past' if day == '2026-04-21' else kind))
            if day == '2026-04-21':
                assert confirm.is_disabled()
                card.locator('input[type=checkbox]').check()
                assert confirm.is_enabled()
                button('Dismiss').click()
                card.wait_for(state='hidden')
            elif kind == 'event':
                attempts.clear()
                button('Edit').click()
                card.get_by_label('Title').fill('Review appointment')
                button('Review').click()
                confirm.evaluate('(b) => {b.click(); b.click()}')
                card.get_by_role('alert').wait_for()
                assert len(attempts) == 1 and attempts[0]['sourceDocumentId']
                snap('plan-retry')
                confirm.click()
                card.get_by_text('Calendar event saved', exact=False).wait_for()
                assert len(attempts) == 2 and attempts[0] == attempts[1]
            else:
                before = len(tasks)
                confirm.evaluate('(b) => {b.click(); b.click()}')
                card.get_by_text('saved', exact=False).wait_for()
                assert len(tasks) == before + 1 and tasks[-1]['originConversationId'] == cid
                assert tasks[-1]['remindAt'] == ('2031-04-20T08:30:00.000Z' if kind == 'reminder' else None)
            button('New conversation').click()
        for action in ['Start now', 'Snooze 15 min', 'Change time', 'Done']:
            print(width, action, flush=True)
            patches.clear()
            tasks[0].update(remindAt=stamp, remindedAt=None, reminderPending=False, status='open')
            if action == 'Start now':
                p.add_init_script("Object.defineProperty(document,'hidden',{value:true})")
            p.goto(url + '/home')
            button(action).wait_for()
            assert len(patches) == 1 and patches[0]['reminderPending']
            if action == 'Start now':
                p.locator('.ch-recent').first.wait_for()
                assert p.evaluate('window.notified') == 1
                snap('reminder')
                nav('Notes').click()
                p.locator('#idea-inbox-capture').wait_for()
                back()
                assert p.locator('.reminder-nudge').count() == 1 and len(patches) == 1 and (p.evaluate('window.notified') == 1)
            button(action).click()
            if action == 'Change time':
                p.locator('#reminder-time').fill((now + datetime.timedelta(days=2)).astimezone(ZoneInfo('Europe/Berlin')).strftime('%Y-%m-%dT%H:%M'))
                button('Save time').click()
            p.locator('.reminder-nudge').wait_for(state='hidden')
            assert len(patches) == 2 and (not patches[-1]['reminderPending'])
            if action == 'Start now':
                p.wait_for_url('**/?view=todos')
            if action == 'Done':
                assert tasks[0]['status'] == 'done'
            if action == 'Snooze 15 min':
                assert abs(datetime.datetime.fromisoformat(tasks[0]['remindAt'].replace('Z', '+00:00')).timestamp() - time.time() - 900) < 10
            if action == 'Change time':
                assert tasks[0]['remindAt'].startswith((now + datetime.timedelta(days=2)).strftime('%Y-%m-%dT%H:%M'))
        assert not errors, errors
        p.locator('.ch-box textarea').fill('Private draft')
        with p.expect_file_chooser() as f:
            button('Attach file').click()
        f.value.set_files(f'sample-home-{width}.png')
        p.locator('.ch-file').wait_for()
        button('Account').click()
        button('Sign out').click()
        p.wait_for_url(url + '/')
        assert not p.locator('.ch-file').count()
        assert not p.evaluate('JSON.stringify(localStorage)+JSON.stringify(sessionStorage)').__contains__('Private draft')
        assert not [c for c in ctx.cookies() if c['name'].startswith('sb-127-auth-token')]
        ctx.clear_cookies()
        p.goto(url + '/')
        p.locator('.shared-site-nav .brand').wait_for()
        assert p.locator('.shared-site-nav .brand').get_attribute('href') == '/'
        assert not p.locator('.app-nav').count()
        for route in ['/home', '/workspace', '/settings', '/?view=inbox', '/?view=documents', '/?view=calendar', '/?view=todos']:
            p.goto(url + route)
            assert p.url.startswith(url + '/login?next='), p.url
        print(width, 'PASS', flush=True)
        ctx.close()
    b.close()
