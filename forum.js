(function () {
  'use strict';

  const api = window.EfsiSupabase;
  const $ = function (selector) { return document.querySelector(selector); };
  const topicList = $('#forum-topic-list');
  const topicsMessage = $('#forum-topics-message');
  const categoryFilter = $('#forum-category-filter');
  const searchInput = $('#forum-search');
  const statusFilter = $('#forum-status-filter');
  let user = api && api.getSession() ? api.getSession().user : null;
  let categories = [];
  let topics = [];
  let profile = null;
  let activeTopic = null;

  function setMessage(element, message, type) {
    if (!element) return;
    element.textContent = message || '';
    element.className = 'status-message' + (type ? ' ' + type : '');
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (character) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character];
    });
  }

  function validUuid(value) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''));
  }

  function friendlyReadError(element) {
    setMessage(element, 'Community data could not be loaded. The forum database may still need setup, or the connection may be temporarily unavailable.', 'error');
  }

  function displayNameFor(id, profiles, post) {
    return post && post.author_display_name ? post.author_display_name : (profiles[id] && profiles[id].display_name ? profiles[id].display_name : 'Community member');
  }

  function formatDate(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleString();
  }

  async function profilesFor(ids) {
    const safeIds = Array.from(new Set(ids.filter(validUuid)));
    if (!safeIds.length) return {};
    const rows = await api.rest('forum_profiles?select=user_id,display_name,bio&user_id=in.(' + safeIds.join(',') + ')');
    const map = {};
    (Array.isArray(rows) ? rows : []).forEach(function (row) {
      if (validUuid(row.user_id)) map[row.user_id] = row;
    });
    return map;
  }

  function fillCategorySelect(select, includeAll) {
    if (!select) return;
    const first = includeAll ? "<option value=''>All categories</option>" : "<option value=''>Select a category</option>";
    select.innerHTML = first + categories.map(function (category) {
      return "<option value='" + escapeHtml(category.id) + "'>" + escapeHtml(category.title) + "</option>";
    }).join('');
  }

  async function loadCategories() {
    const rows = await api.rest('forum_categories?select=id,slug,title,description,sort_order&is_active=eq.true&order=sort_order.asc');
    categories = Array.isArray(rows) ? rows : [];
    fillCategorySelect(categoryFilter, true);
    fillCategorySelect($('#forum-new-topic-category'), false);
  }

  function renderTopics() {
    const query = String(searchInput.value || '').trim().toLocaleLowerCase();
    const categoryId = categoryFilter.value;
    const visible = topics.filter(function (topic) {
      if (categoryId && topic.category_id !== categoryId) return false;
      if (statusFilter && statusFilter.value === 'unanswered' && Number(topic.reply_count || 0) > 0) return false;
      if (statusFilter && statusFilter.value === 'solved' && !topic.accepted_reply_id) return false;
      if (statusFilter && statusFilter.value === 'unsolved' && topic.accepted_reply_id) return false;
      if (!query) return true;
      return (topic.title + ' ' + topic.body + ' ' + (categories.find(function (item) { return item.id === topic.category_id; }) || {}).title)
        .toLocaleLowerCase().includes(query);
    });

    if (!visible.length) {
      topicList.innerHTML = "<div class='empty-state'>No matching topics yet. Try another search or start a useful discussion.</div>";
      return;
    }

    const profiles = topicList._profiles || {};
    topicList.innerHTML = visible.map(function (topic) {
      const category = categories.find(function (item) { return item.id === topic.category_id; });
      const preview = topic.body.length > 280 ? topic.body.slice(0, 280) + '…' : topic.body;
      return "<article class='topic-card'>" +
        "<div class='topic-card-top'><span class='topic-tag'>" + escapeHtml(category ? category.title : 'Discussion') + "</span>" +
        (topic.is_hidden ? "<span class='topic-tag'>HIDDEN FROM PUBLIC</span>" : '') +
        (topic.is_pinned ? "<span class='topic-pin'>PINNED</span>" : '') +
        (topic.is_locked ? "<span class='topic-locked'>LOCKED</span>" : '') +
        (topic.accepted_reply_id ? "<span class='topic-tag'>SOLVED</span>" : '') +
        (Number(topic.reply_count || 0) === 0 ? "<span class='topic-tag'>UNANSWERED</span>" : "<span class='topic-tag'>" + Number(topic.reply_count || 0) + (Number(topic.reply_count || 0) === 1 ? ' REPLY' : ' REPLIES') + "</span>") + "</div>" +
        "<h3><a class='topic-open topic-index-link' href='/forum/topic/" + encodeURIComponent(topic.id) + "/" + String(topic.title || 'discussion').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) + "'>" + escapeHtml(topic.title) + "</a></h3>" +
        "<p class='topic-preview'>" + escapeHtml(preview) + "</p>" +
        "<div class='topic-meta'><span>By <strong>" + escapeHtml(displayNameFor(topic.author_id, profiles, topic)) + "</strong>" + "</span><span>" + escapeHtml(formatDate(topic.created_at)) + "</span></div>" +
        "</article>";
    }).join('');
  }

  async function loadTopics() {
    if (!api) {
      setMessage(topicsMessage, 'Account service is unavailable. Please try again later.', 'error');
      return;
    }
    setMessage(topicsMessage, 'Loading topics…');
    try {
      const searchTerm = String(searchInput && searchInput.value || '').trim();
      const rows = searchTerm.length >= 2
        ? await api.rest('rpc/forum_search_topics', { method: 'POST', body: { p_query: searchTerm, p_limit: 100 } })
        : await api.rest('forum_topics?select=id,category_id,author_id,title,body,is_pinned,is_locked,is_hidden,accepted_reply_id,author_display_name,created_at&order=is_pinned.desc,created_at.desc&limit=100');
      topics = Array.isArray(rows) ? rows : [];
      topics.forEach(function (topic) { topic.reply_count = 0; });
      const topicIds = topics.filter(function (topic) { return validUuid(topic.id); }).map(function (topic) { return topic.id; });
      if (topicIds.length) {
        try {
          const replyRows = await api.rest('forum_replies?select=topic_id&topic_id=in.(' + topicIds.join(',') + ')&is_hidden=eq.false&limit=5000');
          (Array.isArray(replyRows) ? replyRows : []).forEach(function (reply) {
            const topic = topics.find(function (item) { return item.id === reply.topic_id; });
            if (topic) topic.reply_count += 1;
          });
        } catch (_) { /* Topic browsing remains available if reply counts cannot be loaded. */ }
      }
      if (topicIds.length) {
        try {
          const editorialRows = await api.rest('forum_topics?select=id,author_display_name&id=in.(' + topicIds.join(',') + ')');
          const editorialById = {};
          (Array.isArray(editorialRows) ? editorialRows : []).forEach(function (row) { editorialById[row.id] = row; });
          topics.forEach(function (topic) {
            if (editorialById[topic.id]) {
              topic.author_display_name = editorialById[topic.id].author_display_name;
            }
          });
        } catch (_) { /* Search RPC may use an older schema until the additive migration is applied. */ }
      }
      topicList._profiles = await profilesFor(topics.map(function (topic) { return topic.author_id; }));
      setMessage(topicsMessage, '');
      renderTopics();
    } catch (_) {
      topics = [];
      topicList.innerHTML = '';
      friendlyReadError(topicsMessage);
    }
  }

  async function loadProfile() {
    profile = null;
    if (!user || !validUuid(user.id)) return;
    const rows = await api.rest('forum_profiles?select=user_id,display_name,bio&user_id=eq.' + encodeURIComponent(user.id) + '&limit=1');
    profile = Array.isArray(rows) && rows.length ? rows[0] : null;
    $('#forum-display-name').value = profile ? profile.display_name : '';
    const isAdmin = Boolean(user && String(user.app_metadata && user.app_metadata.role || '').toLowerCase() === 'admin');
    $('#forum-username-panel').hidden = !user || (Boolean(profile && profile.display_name) && !isAdmin);
    $('#username-heading').textContent = isAdmin ? 'Change your username' : 'Set your username';
    $('#forum-username-help').textContent = isAdmin
      ? 'Admin account: you can change your username whenever you want.'
      : 'All members must save a username before posting, replying or chatting.';
    setMessage($('#forum-username-message'), profile && profile.display_name
      ? (isAdmin ? 'Admin username is saved. You can change it any time.' : 'Username saved.')
      : 'A username is required before you can participate.');
  }

  async function loadModerationQueue() {
    const panel = $('#forum-moderation-panel');
    const list = $('#forum-moderation-list');
    const message = $('#forum-moderation-message');
    if (!panel || !user || !['admin', 'moderator'].includes(String(user.app_metadata && user.app_metadata.role || '').toLowerCase())) return;
    setMessage(message, 'Loading open reports…');
    try {
      const reports = await api.rest('forum_reports?select=id,reporter_id,topic_id,reply_id,reason,status,created_at&status=eq.open&order=created_at.asc&limit=50');
      const rows = Array.isArray(reports) ? reports : [];
      const targets = await Promise.all(rows.map(async function (report) {
        try {
          if (report.topic_id) {
            const found = await api.rest('forum_topics?select=id,title,is_hidden,is_locked&id=eq.' + encodeURIComponent(report.topic_id) + '&limit=1');
            return { report: report, target: Array.isArray(found) ? found[0] : null, kind: 'topic' };
          }
          const found = await api.rest('forum_replies?select=id,body,is_hidden,topic_id&id=eq.' + encodeURIComponent(report.reply_id) + '&limit=1');
          return { report: report, target: Array.isArray(found) ? found[0] : null, kind: 'reply' };
        } catch (_) { return { report: report, target: null, kind: report.topic_id ? 'topic' : 'reply' }; }
      }));
      if (!targets.length) {
        list.innerHTML = "<div class='empty-state'>No open reports. The moderation queue is clear.</div>";
        setMessage(message, '');
        return;
      }
      list.innerHTML = targets.map(function (entry) {
        const report = entry.report;
        const target = entry.target;
        const targetText = target ? (entry.kind === 'topic' ? target.title : target.body) : 'Target content is unavailable or was removed.';
        const status = target && target.is_hidden ? ' · Already hidden' : '';
        const topicActions = entry.kind === 'topic' && target ? "<button type='button' class='button button-outline' data-mod-action='lock-topic' data-target-id='" + escapeHtml(target.id) + "'>" + (target.is_locked ? 'Unlock topic' : 'Lock topic') + "</button>" : '';
        const hideAction = target && !target.is_hidden ? "<button type='button' class='button button-outline' data-mod-action='hide-" + entry.kind + "' data-target-id='" + escapeHtml(target.id) + "'>Hide " + entry.kind + "</button>" : '';
        const editAction = target ? "<button type='button' class='button button-outline' data-mod-action='edit-" + entry.kind + "' data-target-id='" + escapeHtml(target.id) + "'>Edit " + entry.kind + "</button>" : '';
        const deleteAction = target ? "<button type='button' class='button button-outline' data-mod-action='delete-" + entry.kind + "' data-target-id='" + escapeHtml(target.id) + "'>Delete " + entry.kind + "</button>" : '';
        const resolveAction = "<button type='button' class='button button-lime' data-mod-action='resolve-report' data-report-id='" + escapeHtml(report.id) + "'>Resolve report</button>";
        return "<article class='topic-card'><div class='topic-card-top'><span class='topic-tag'>" + (entry.kind === 'topic' ? 'Reported topic' : 'Reported reply') + "</span><span class='state-pill'>" + escapeHtml(report.status) + "</span></div>" +
          "<h3>" + escapeHtml(targetText.slice(0, 220)) + "</h3><p class='topic-preview'>" + escapeHtml(report.reason) + "</p>" +
          "<div class='topic-meta'><span>Reported " + escapeHtml(formatDate(report.created_at)) + escapeHtml(status) + "</span></div>" +
          "<div class='auth-actions'>" + hideAction + editAction + topicActions + deleteAction + resolveAction + "</div></article>";
      }).join('');
      setMessage(message, targets.length + ' open report(s).');
    } catch (_) {
      list.innerHTML = '';
      setMessage(message, 'The moderation queue could not be loaded. Confirm the account has an admin or moderator role.', 'error');
    }
  }

  async function handleModerationAction(button) {
    if (!user || !['admin', 'moderator'].includes(String(user.app_metadata && user.app_metadata.role || '').toLowerCase())) return;
    const action = button.getAttribute('data-mod-action');
    const targetId = button.getAttribute('data-target-id');
    const reportId = button.getAttribute('data-report-id');
    button.disabled = true;
    try {
      const session = api && api.getSession ? api.getSession() : null;
      const token = session && session.access_token;
      if (!token) throw new Error('Moderator sign-in expired. Please sign in again.');
      const submitCentralAction = async function(type, centralAction, id, extra) {
        const response = await fetch('/api/admin/moderation', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify(Object.assign({ type: type, action: centralAction, id: id }, extra || {}))
        });
        let result = {};
        try { result = await response.json(); } catch (_) {}
        if (!response.ok) throw new Error(result.error || 'Moderation action could not be saved.');
        return result;
      };

      if (action === 'resolve-report' && validUuid(reportId)) {
        await submitCentralAction('forum_reports', 'resolve', reportId);
      } else if ((action === 'hide-topic' || action === 'hide-reply') && validUuid(targetId)) {
        await submitCentralAction(action === 'hide-topic' ? 'forum_topics' : 'forum_replies', 'hide', targetId);
      } else if ((action === 'edit-topic' || action === 'edit-reply') && validUuid(targetId)) {
        const isTopic = action === 'edit-topic';
        const table = isTopic ? 'forum_topics' : 'forum_replies';
        const rows = await api.rest(table + '?select=id,title,body&id=eq.' + encodeURIComponent(targetId) + '&limit=1');
        const row = Array.isArray(rows) ? rows[0] : null;
        if (!row) throw new Error('Content not found');
        const title = isTopic ? window.prompt('Edit topic title (8–160 characters):', row.title || '') : null;
        if (isTopic && title === null) return;
        const body = window.prompt('Edit public content:', row.body || '');
        if (body === null) return;
        if (isTopic && (title.trim().length < 8 || title.trim().length > 160)) throw new Error('Topic title must be 8–160 characters');
        if (body.trim().length < (isTopic ? 20 : 2) || body.trim().length > (isTopic ? 12000 : 8000)) throw new Error('Content length is invalid');
        await submitCentralAction(isTopic ? 'forum_topics' : 'forum_replies', 'edit', targetId, isTopic
          ? { title: title.trim(), body: body.trim() }
          : { body: body.trim() });
      } else if ((action === 'delete-topic' || action === 'delete-reply') && validUuid(targetId)) {
        if (!window.confirm('Permanently delete this ' + (action === 'delete-topic' ? 'topic and its replies' : 'reply') + '? This cannot be undone.')) return;
        const type = action === 'delete-topic' ? 'forum_topics' : 'forum_replies';
        await submitCentralAction(type, 'delete', targetId, { confirmPermanentDelete: true });
      } else if (action === 'lock-topic' && validUuid(targetId)) {
        const topic = await api.rest('forum_topics?select=id,is_locked&id=eq.' + encodeURIComponent(targetId) + '&limit=1');
        const row = Array.isArray(topic) ? topic[0] : null;
        if (!row) throw new Error('Topic not found');
        await submitCentralAction('forum_topics', row.is_locked ? 'unlock' : 'lock', targetId);
      } else {
        throw new Error('Invalid moderation action');
      }
      setMessage($('#forum-moderation-message'), 'Moderation action saved.', 'success');
      await loadModerationQueue();
      await loadTopics();
      if (activeTopic) {
        const current = topics.find(function (item) { return item.id === activeTopic.id; });
        if (!current || current.is_hidden) {
          activeTopic = null;
          $('#forum-thread-panel').hidden = true;
          $('.topics-panel').hidden = false;
        }
      }
    } catch (_) {
      setMessage($('#forum-moderation-message'), 'The action could not be saved. Check moderator permissions and try again.', 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function refreshAuthState() {
    user = api && api.getSession() ? api.getSession().user : null;
    const signedIn = Boolean(user && validUuid(user.id));
    const isModerator = Boolean(user && ['admin', 'moderator'].includes(String(user.app_metadata && user.app_metadata.role || '').toLowerCase()));
    $('#forum-moderation-panel').hidden = !isModerator;
    if (isModerator) loadModerationQueue();
    $('#account-state').textContent = signedIn ? 'Signed in' : 'Not signed in';
    $('#forum-auth-email').closest('label').hidden = signedIn;
    $('#forum-auth-password').closest('label').hidden = signedIn;
    $('#forum-sign-in').hidden = signedIn;
    $('#forum-sign-up').hidden = signedIn;
    $('#forum-sign-out').hidden = !signedIn;
    $('#forum-username-panel').hidden = true;
    $('#forum-new-topic-toggle').disabled = !signedIn;
    document.querySelectorAll('.forum-request-form button[type="submit"]').forEach(function(button){button.disabled=!signedIn;});
    $('#forum-reply-form').hidden = !signedIn || !activeTopic || activeTopic.is_locked;
    if (signedIn) {
      try {
        await loadProfile();
        setMessage($('#forum-auth-message'), 'Signed in. Your email and private ECU orders are not shown publicly.', 'success');
        loadCustomerRequests();
      } catch (_) {
        profile = null;
        setMessage($('#forum-username-message'), 'Username could not be loaded. Refresh and try again.', 'error');
      }
    } else {
      profile = null;
      setMessage($('#forum-auth-message'), 'Sign in or create an account to post and reply.');
      setMessage($('#forum-username-message'), '');
      $('#forum-request-list').textContent = 'Sign in to view requests.';
    }
  }

  async function openTopic(topicId) {
    if (!validUuid(topicId)) return;
    let topic = topics.find(function (item) { return item.id === topicId; });
    try {
      const found = await api.rest('forum_topics?select=id,category_id,author_id,title,body,is_pinned,is_locked,is_hidden,accepted_reply_id,author_display_name,created_at&id=eq.' + encodeURIComponent(topicId) + '&limit=1');
      if (Array.isArray(found) && found.length) topic = found[0];
    } catch (_) {}
    if (!topic) {
      setMessage(topicsMessage, 'That topic is unavailable or has been hidden by moderation.', 'error');
      return;
    }
    activeTopic = topic;
    $('#forum-topics-heading');
    $('#forum-thread-title').textContent = topic.title;
    const category = categories.find(function (item) { return item.id === topic.category_id; });
    $('#forum-thread-category').textContent = category ? category.title : 'Workshop discussion';
    $('#forum-thread-meta').textContent = 'By ' + displayNameFor(topic.author_id, topicList._profiles || {}, topic) +  + ' · ' + formatDate(topic.created_at) + (topic.is_pinned ? ' · Pinned' : '') + (topic.is_hidden ? ' · Awaiting approval' : '');
    $('#forum-thread-body').textContent = topic.body;
    $('#forum-thread-category').textContent = (category ? category.title : 'Workshop discussion') + (topic.accepted_reply_id ? ' · SOLVED' : '');
    $('#forum-report-topic').hidden = !user;
    $('#forum-topics-heading');
    $('.topics-panel').hidden = true;
    $('#forum-new-topic-panel').hidden = true;
    $('#forum-thread-panel').hidden = false;
    $('#forum-reply-form').hidden = !user || topic.is_locked;
    if (topic.is_locked) setMessage($('#forum-reply-form-message'), 'This topic is locked by a moderator.');
    else setMessage($('#forum-reply-form-message'), '');
    await loadReplies(topic.id);
    window.scrollTo({ top: $('#forum-thread-panel').getBoundingClientRect().top + window.scrollY - 12, behavior: 'smooth' });
  }

  async function loadReplies(topicId) {
    const list = $('#forum-reply-list');
    const message = $('#forum-replies-message');
    list.innerHTML = '';
    setMessage(message, 'Loading replies…');
    try {
      const rows = await api.rest('forum_replies?select=id,topic_id,author_id,body,is_hidden,author_display_name,created_at&topic_id=eq.' + encodeURIComponent(topicId) + '&order=created_at.asc&limit=200');
      const replies = Array.isArray(rows) ? rows : [];
      const profiles = await profilesFor(replies.map(function (reply) { return reply.author_id; }));
      $('#forum-reply-count').textContent = replies.length + (replies.length === 1 ? ' reply' : ' replies');
      setMessage(message, replies.length ? '' : 'No replies yet. Share a useful test result or a clarifying question.');
      list.innerHTML = replies.map(function (reply) {
        return "<article class='reply-card" + (activeTopic.accepted_reply_id === reply.id ? " accepted-solution-card" : "") + "'><div class='reply-card-head'><strong>" + escapeHtml(displayNameFor(reply.author_id, profiles, reply)) + "</strong>" + "<span>" + (activeTopic.accepted_reply_id === reply.id ? "<span class='topic-tag'>ACCEPTED SOLUTION</span> " : "") + (reply.is_hidden ? "<span class='topic-tag'>HIDDEN FROM PUBLIC</span> " : "") + escapeHtml(formatDate(reply.created_at)) + "</span></div>" +
          "<p class='reply-card-body'>" + escapeHtml(reply.body) + "</p>" +
          ((user && activeTopic && activeTopic.author_id === user.id) ? "<div class='reply-card-actions'><button type='button' class='button button-outline accept-solution' data-reply-id='" + escapeHtml(reply.id) + "'>" + (activeTopic.accepted_reply_id === reply.id ? 'Unmark solution' : 'Accept solution') + "</button> <button type='button' class='plain-report report-reply' data-reply-id='" + escapeHtml(reply.id) + "'>Report reply</button></div>" : (user ? "<div class='reply-card-actions'><button type='button' class='plain-report report-reply' data-reply-id='" + escapeHtml(reply.id) + "'>Report reply</button></div>" : '')) +
          "</article>";
      }).join('');
    } catch (_) {
      $('#forum-reply-count').textContent = 'Replies';
      friendlyReadError(message);
    }
  }

  async function submitReport(topicId, replyId) {
    if (!user) {
      window.alert('Sign in before sending a report.');
      return;
    }
    const reason = window.prompt('Briefly explain why this content should be reviewed. Do not include private customer data.');
    if (reason === null) return;
    if (reason.trim().length < 10 || reason.trim().length > 1000) {
      window.alert('Please enter a reason between 10 and 1000 characters.');
      return;
    }
    try {
      await api.rest('forum_reports', {
        method: 'POST',
        body: { reporter_id: user.id, topic_id: topicId || null, reply_id: replyId || null, reason: reason.trim() },
        prefer: 'return=minimal'
      });
      window.alert('Report submitted privately for moderator review.');
    } catch (_) {
      window.alert('The report could not be submitted. It may already exist or the item may no longer be available.');
    }
  }

  $('#forum-auth-form').addEventListener('submit', async function (event) {
    event.preventDefault();
    if (!api) {
      setMessage($('#forum-auth-message'), 'Account service is unavailable. Please try again later.', 'error');
      return;
    }
    const email = $('#forum-auth-email').value.trim();
    const password = $('#forum-auth-password').value;
    $('#forum-sign-in').disabled = true;
    try {
      await api.signIn(email, password);
      $('#forum-auth-password').value = '';
      await refreshAuthState();
      await loadTopics();
    } catch (_) {
      setMessage($('#forum-auth-message'), 'Sign-in failed. Check the credentials and try again.', 'error');
    } finally {
      $('#forum-sign-in').disabled = false;
    }
  });

  $('#forum-sign-up').addEventListener('click', async function () {
    if (!api) return setMessage($('#forum-auth-message'), 'Account service is unavailable. Please try again later.', 'error');
    const email = $('#forum-auth-email').value.trim();
    const password = $('#forum-auth-password').value;
    if (!email || password.length < 8) return setMessage($('#forum-auth-message'), 'Enter a valid email and a password with at least 8 characters.', 'error');
    $('#forum-sign-up').disabled = true;
    try {
      const result = await api.signUp(email, password);
      $('#forum-auth-password').value = '';
      await refreshAuthState();
      if (result && result.access_token) {
        setMessage($('#forum-auth-message'), 'Account created. Set your public display name before posting.', 'success');
      } else {
        setMessage($('#forum-auth-message'), 'Account request received. Verify your email if confirmation is enabled, then sign in.', 'success');
      }
    } catch (_) {
      setMessage($('#forum-auth-message'), 'Account creation could not be completed. Check the details or try signing in if you already have an account.', 'error');
    } finally {
      $('#forum-sign-up').disabled = false;
    }
  });

  $('#forum-sign-out').addEventListener('click', async function () {
    try { await api.signOut(); } catch (_) {}
    activeTopic = null;
    $('#forum-thread-panel').hidden = true;
    $('.topics-panel').hidden = false;
    await refreshAuthState();
    await loadTopics();
  });

  $('#forum-username-form').addEventListener('submit', async function (event) {
    event.preventDefault();
    if (!user || !validUuid(user.id)) return setMessage($('#forum-username-message'), 'Sign in before saving your username.', 'error');
    const displayName = $('#forum-display-name').value.trim();
    if (displayName.length < 2 || displayName.length > 32) {
      return setMessage($('#forum-username-message'), 'Username must be 2–32 characters.', 'error');
    }
    const button = $('#forum-username-form').querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      await api.rest('forum_profiles?on_conflict=user_id', {
        method: 'POST',
        body: { user_id: user.id, display_name: displayName, bio: '' },
        prefer: 'resolution=merge-duplicates,return=representation'
      });
      await loadProfile();
      await loadTopics();
      setMessage($('#forum-username-message'), 'Username saved.', 'success');
    } catch (_) {
      setMessage($('#forum-username-message'), 'Username could not be saved. It may already be in use; try another.', 'error');
    } finally {
      button.disabled = false;
    }
  });

  $('#forum-new-topic-toggle').addEventListener('click', function () {
    if (!user) return;
    $('#forum-thread-panel').hidden = true;
    $('#forum-new-topic-panel').hidden = false;
    $('#forum-new-topic-title').focus();
  });
  $('#forum-cancel-topic').addEventListener('click', function () {
    $('#forum-new-topic-panel').hidden = true;
  });

  $('#forum-new-topic-form').addEventListener('submit', async function (event) {
    event.preventDefault();
    if (!user) return setMessage($('#forum-create-message'), 'Sign in before creating a topic.', 'error');
    if (!profile) return setMessage($('#forum-create-message'), 'Save your username before creating a topic.', 'error');
    const categoryId = $('#forum-new-topic-category').value;
    const title = $('#forum-new-topic-title').value.trim();
    const body = $('#forum-new-topic-body').value.trim();
    if (!validUuid(categoryId) || title.length < 8 || title.length > 160 || body.length < 20 || body.length > 12000) {
      return setMessage($('#forum-create-message'), 'Choose a category, use a title of 8–160 characters and details of 20–12,000 characters.', 'error');
    }
    const button = $('#forum-new-topic-form').querySelector('button[type=submit]');
    button.disabled = true;
    try {
      const created = await api.rest('forum_topics?select=id,category_id,author_id,title,body,is_pinned,is_locked,is_hidden,created_at', {
        method: 'POST',
        body: { category_id: categoryId, author_id: user.id, title: title, body: body },
        prefer: 'return=representation'
      });
      const newTopic = Array.isArray(created) ? created[0] : created;
      $('#forum-new-topic-form').reset();
      $('#forum-new-topic-panel').hidden = true;
      setMessage(topicsMessage, newTopic && newTopic.is_hidden ? 'Topic submitted for approval. It will be visible to the community after review.' : 'Topic published.', 'success');
      await loadTopics();
      if (newTopic && validUuid(newTopic.id)) await openTopic(newTopic.id);
    } catch (_) {
      setMessage($('#forum-create-message'), 'Topic could not be published. Check the category and sign-in, or try again later.', 'error');
    } finally {
      button.disabled = false;
    }
  });

  $('#forum-topic-list').addEventListener('click', function (event) {
    const button = event.target.closest('.topic-open');
    if (button) openTopic(button.getAttribute('data-topic-id'));
  });
  categoryFilter.addEventListener('change', renderTopics);
  if (statusFilter) statusFilter.addEventListener('change', renderTopics);
  let searchReloadHandle = null;
  searchInput.addEventListener('input', function () {
    if (searchReloadHandle) window.clearTimeout(searchReloadHandle);
    searchReloadHandle = window.setTimeout(function () {
      if (String(searchInput.value || '').trim().length >= 2) loadTopics();
      else loadTopics();
    }, 250);
  });

  $('#forum-back-topics').addEventListener('click', function () {
    activeTopic = null;
    $('#forum-thread-panel').hidden = true;
    $('.topics-panel').hidden = false;
    setMessage(topicsMessage, '');
    window.scrollTo({ top: $('.topics-panel').getBoundingClientRect().top + window.scrollY - 12, behavior: 'smooth' });
  });
  $('#forum-load-topics').addEventListener('click', loadTopics);
  $('#forum-refresh-reports').addEventListener('click', loadModerationQueue);
  $('#forum-moderation-list').addEventListener('click', function (event) {
    const button = event.target.closest('[data-mod-action]');
    if (button) handleModerationAction(button);
  });
  $('#forum-report-topic').addEventListener('click', function () {
    if (activeTopic) submitReport(activeTopic.id, null);
  });
  $('#forum-reply-list').addEventListener('click', async function (event) {
    const acceptButton = event.target.closest('.accept-solution');
    if (acceptButton && activeTopic && user && activeTopic.author_id === user.id) {
      const replyId = acceptButton.getAttribute('data-reply-id');
      acceptButton.disabled = true;
      try {
        await api.rest('rpc/forum_set_accepted_reply', { method: 'POST', body: { p_topic_id: activeTopic.id, p_reply_id: activeTopic.accepted_reply_id === replyId ? null : replyId }, prefer: 'return=representation' });
        const result = await api.rest('forum_topics?select=id,category_id,author_id,title,body,is_pinned,is_locked,accepted_reply_id,created_at&id=eq.' + encodeURIComponent(activeTopic.id) + '&limit=1');
        const updated = Array.isArray(result) ? result[0] : null;
        if (!updated) throw new Error('Topic unavailable');
        activeTopic = updated;
        const topicIndex = topics.findIndex(function (item) { return item.id === updated.id; });
        if (topicIndex >= 0) topics[topicIndex].accepted_reply_id = updated.accepted_reply_id;
        setMessage($('#forum-replies-message'), updated.accepted_reply_id ? 'Accepted solution saved.' : 'Accepted solution removed.', 'success');
        await loadReplies(activeTopic.id);
        renderTopics();
      } catch (_) {
        setMessage($('#forum-replies-message'), 'Could not update the accepted solution. Only the topic author can change it.', 'error');
      } finally { acceptButton.disabled = false; }
      return;
    }
    const button = event.target.closest('.report-reply');
    if (button && activeTopic) submitReport(null, button.getAttribute('data-reply-id'));
  });

  $('#forum-reply-form').addEventListener('submit', async function (event) {
    event.preventDefault();
    if (!user || !activeTopic || activeTopic.is_locked) return;
    if (!profile) return setMessage($('#forum-reply-form-message'), 'Save your username before replying.', 'error');
    const body = $('#forum-reply-body').value.trim();
    if (body.length < 2 || body.length > 8000) return setMessage($('#forum-reply-form-message'), 'Replies must be 2–8,000 characters.', 'error');
    const button = $('#forum-reply-form').querySelector('button[type=submit]');
    button.disabled = true;
    try {
      const savedReply = await api.rest('forum_replies?select=id,is_hidden', {
        method: 'POST',
        body: { topic_id: activeTopic.id, author_id: user.id, body: body },
        prefer: 'return=representation'
      });
      const postedReply = Array.isArray(savedReply) ? savedReply[0] : savedReply;
      $('#forum-reply-body').value = '';
      setMessage($('#forum-reply-form-message'), postedReply && postedReply.is_hidden ? 'Reply submitted for approval. It will appear after review.' : 'Reply posted.', 'success');
      await loadReplies(activeTopic.id);
      await loadTopics();
    } catch (_) {
      setMessage($('#forum-reply-form-message'), 'Reply could not be posted. The topic may be locked, moderated or temporarily unavailable.', 'error');
    } finally {
      button.disabled = false;
    }
  });


  // Public live workshop chat: real authenticated messages only; no fabricated members.
  // Enforce the requested first-section order after the page is parsed.
  // Start visitors at the top of the forum rather than restoring a previous lower scroll position.
  if (window.location.pathname.endsWith('/forum.html')) {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }
  const forumMain = document.querySelector('main.forum-main');
  const liveChatFirst = document.getElementById('live-chat');
  if (forumMain && liveChatFirst && forumMain.firstElementChild !== liveChatFirst) {
    forumMain.insertBefore(liveChatFirst, forumMain.firstElementChild);
  }

  const chatSearchInput = $('#forum-chat-search');
  const chatSearchResults = $('#forum-chat-search-results');
  let chatSearchTimer = null;
  let chatSearchRequest = 0;
    const chatList = $('#forum-chat-list');
  const chatForm = $('#forum-chat-form');
  const chatInput = $('#forum-chat-input');
  const chatSend = $('#forum-chat-send');
  const chatStatus = $('#forum-chat-status');
  let chatRefreshBusy = false;
  let chatMessagesById = {};
  let selectedChatReply = null;
  let chatProfilesCache = {};
  function renderChatMessage(row, displayName, profiles) {
    const article = document.createElement('article'); article.className = 'forum-chat-message'; article.setAttribute('data-chat-message-id', row.id);
    const avatar = document.createElement('span'); avatar.className = 'forum-chat-avatar'; avatar.setAttribute('aria-hidden','true');
    avatar.textContent = String(displayName || 'C').trim().split(/\\s+/).slice(0,2).map(function(part){return part.charAt(0).toUpperCase();}).join('') || 'C';
    const head = document.createElement('div'); head.className = 'forum-chat-message-head';
    const who = document.createElement('strong'); who.textContent = displayName || 'Community member';
    const time = document.createElement('time'); time.dateTime = row.created_at || ''; time.textContent = formatDate(row.created_at);
    const body = document.createElement('p'); body.textContent = row.body || ''; head.append(who,time); article.append(avatar,head,body);
    if (row.is_hidden) { const pending = document.createElement('span'); pending.className = 'topic-tag'; pending.textContent = 'HIDDEN FROM PUBLIC'; article.append(pending); }
    if (row.reply_to_message_id) { const parent=chatMessagesById[row.reply_to_message_id]; const reference=document.createElement('div'); reference.className='chat-reply-reference';
      if(parent){const label=document.createElement('strong');label.textContent='Replying to '+displayNameFor(parent.author_id,profiles)+': ';const preview=document.createElement('span');preview.textContent=String(parent.body||'').slice(0,220)+(String(parent.body||'').length>220?'…':'');reference.append(label,preview);}
      else reference.textContent='Reply to an earlier community message'; article.append(reference);}
    if(user){const reply=document.createElement('button');reply.type='button';reply.className='chat-reply-button';reply.setAttribute('data-reply-chat-id',row.id);reply.textContent='Reply ↩';article.append(reply);}
    return article;
  }
  async function loadChatMessages() {
    if (!api || !chatList || chatRefreshBusy) return;
    chatRefreshBusy = true;
    try {
      const rows = await api.rest('forum_chat_messages?select=id,author_id,body,created_at,reply_to_message_id,is_hidden&order=created_at.desc&limit=100');
      const messages = Array.isArray(rows) ? rows.slice().reverse() : [];
      chatMessagesById = {}; messages.forEach(function(row){chatMessagesById[row.id]=row;});
      const missing=Array.from(new Set(messages.map(function(row){return row.reply_to_message_id;}).filter(function(id){return id&&!chatMessagesById[id]&&validUuid(id);})));
      if(missing.length){try{const parents=await api.rest('forum_chat_messages?select=id,author_id,body,created_at&id=in.('+missing.join(',')+')');(Array.isArray(parents)?parents:[]).forEach(function(row){chatMessagesById[row.id]=row;});}catch(_){}}
      const ids=messages.map(function(row){return row.author_id;}).concat(Object.values(chatMessagesById).map(function(row){return row.author_id;}));
      const profiles=await profilesFor(ids); chatProfilesCache=profiles;
      const nearBottom=chatList.scrollHeight-chatList.scrollTop-chatList.clientHeight<100;
      chatList.replaceChildren();
      if(!messages.length){const empty=document.createElement('div');empty.className='forum-chat-message empty';empty.textContent='No live messages yet. Sign in and start the first real conversation.';chatList.append(empty);}
      else {messages.forEach(function(row){chatList.append(renderChatMessage(row,displayNameFor(row.author_id,profiles),profiles));});if(nearBottom)chatList.scrollTop=chatList.scrollHeight;}
      if(chatStatus)chatStatus.textContent=user?'Signed in. Use Reply to mention the member you are answering.':'Sign in to post. Public messages are visible to visitors.';
      if(chatSend)chatSend.disabled=!user;
    } catch (_) {chatList.replaceChildren();const empty=document.createElement('div');empty.className='forum-chat-message empty';empty.textContent='Live chat is temporarily unavailable. You can still search and read workshop topics below.';chatList.append(empty);}
    finally {chatRefreshBusy=false;}
  }
  function classifyChatTopic(message) {
    const q = String(message || '').toLowerCase();
    const dtc = q.match(/\b(?:dtc\s*)?((?:p|b|c|u)[0-3][0-9a-f]{3})\b/i);
    if (dtc || /\bdtc\b|fault code|trouble code|diagnostic code|check engine|freeze.?frame/i.test(q)) {
      return { slug: 'dtc-troubleshooting', title: (dtc ? dtc[1].toUpperCase() + ' — ' : '') + 'DTC troubleshooting: ' + String(message).trim().slice(0, 110) };
    }
    if (/\b(edc\d+|md1|mdg1|dcm\s*\d|me\d+|ecu|ecm|pcm|bosch|denso|continental)\b/i.test(q)) {
      return { slug: 'ecu-identification', title: 'ECU identification: ' + String(message).trim().slice(0, 130) };
    }
    if (/wiring|wire harness|pinout|connector|ground wire|voltage drop|short circuit|open circuit|continuity test/i.test(q)) {
      return { slug: 'wiring-electrical', title: 'Wiring & electrical: ' + String(message).trim().slice(0, 130) };
    }
    if (/winols|j2534|openport|flash tool|bench tool|diagnostic tool|software version|license|licence/i.test(q)) {
      return { slug: 'tools-software', title: 'Tools & software: ' + String(message).trim().slice(0, 130) };
    }
    if (/airbag|srs|high voltage|hybrid battery|ev battery|restraint system/i.test(q)) {
      return { slug: 'workshop-safety', title: 'Workshop safety: ' + String(message).trim().slice(0, 130) };
    }
    return null;
  }
  function assistantReply(message) {
    const q = message.toLowerCase();
    if (/dtc|fault code|p0[0-9a-f]{3}/i.test(q)) return 'Community Assistant (automated): Please include the exact DTC, vehicle year/engine, ECU part number, freeze-frame data and tests already performed. Verify the next step against authoritative service information; this is not a confirmed diagnosis.';
    if (/ecu|edc|md1|dcm|bosch|denso/i.test(q)) return 'Community Assistant (automated): Please share the ECU label/part number, HW/SW identifiers, vehicle details and read method. Keep the original file unchanged and do not post customer identifiers or paid files.';
    if (/airbag|srs|crash/i.test(q)) return 'Community Assistant (automated): SRS is a safety-critical system. Follow the manufacturer procedure and applicable law; verify the module and fault data before any repair. Do not bypass safety restraints.';
    return 'Community Assistant (automated): To help other technicians respond, add vehicle/year/engine, ECU or module number, exact fault/symptom, measurements and steps already tried. This automated note is not a human member or a verified repair answer.';
  }
  async function searchLiveChat() {
    if (!chatSearchInput || !chatSearchResults || !api) return;
    const query = String(chatSearchInput.value || '').trim();
    const requestId = ++chatSearchRequest;
    if (query.length < 2) {
      chatSearchResults.hidden = true;
      chatSearchResults.replaceChildren();
      return;
    }
    chatSearchResults.hidden = false;
    chatSearchResults.replaceChildren();
    const loading = document.createElement('p');
    loading.className = 'muted';
    loading.textContent = 'Searching saved live chat messages…';
    chatSearchResults.append(loading);
    try {
      const safeQuery = query.replace(/[%,()]/g, ' ').replace(/\\s+/g, ' ').trim().slice(0, 80);
      const rows = await api.rest('forum_chat_messages?select=id,author_id,body,created_at&body=ilike.*' + encodeURIComponent(safeQuery) + '*&order=created_at.desc&limit=100');
      if (requestId !== chatSearchRequest) return;
      chatSearchResults.replaceChildren();
      if (!Array.isArray(rows) || !rows.length) {
        const empty = document.createElement('p');
        empty.className = 'muted';
        empty.textContent = 'No matching live chat messages found. Try a shorter keyword, ECU number or DTC.';
        chatSearchResults.append(empty);
        return;
      }
      const profiles = await profilesFor(rows.map(function(row) { return row.author_id; }));
      rows.forEach(function(row) {
        const card = document.createElement('article');
        card.className = 'forum-chat-message';
        const head = document.createElement('div');
        head.className = 'forum-chat-message-head';
        const author = document.createElement('strong');
        author.textContent = displayNameFor(row.author_id, profiles);
        const date = document.createElement('span');
        date.className = 'muted';
        date.textContent = formatDate(row.created_at);
        const body = document.createElement('p');
        body.textContent = row.body || '';
        head.append(author, date);
        card.append(head, body);
        chatSearchResults.append(card);
      });
      const count = document.createElement('p');
      count.className = 'muted';
      count.textContent = 'Showing ' + rows.length + ' matching messages (maximum 100).';
      chatSearchResults.prepend(count);
    } catch (_) {
      if (requestId !== chatSearchRequest) return;
      chatSearchResults.replaceChildren();
      const error = document.createElement('p');
      error.className = 'status-message error';
      error.textContent = 'Live chat search is temporarily unavailable. Try again shortly.';
      chatSearchResults.append(error);
    }
  }
  if (chatSearchInput) chatSearchInput.addEventListener('input', function() {
    if (chatSearchTimer) window.clearTimeout(chatSearchTimer);
    chatSearchTimer = window.setTimeout(searchLiveChat, 300);
  });

  if(chatList)chatList.addEventListener('click',function(event){const button=event.target.closest('[data-reply-chat-id]');if(!button)return;const row=chatMessagesById[button.getAttribute('data-reply-chat-id')];if(!row)return;selectedChatReply=row;const context=$('#forum-chat-reply-context');context.replaceChildren();const label=document.createElement('span');label.textContent='Replying to '+displayNameFor(row.author_id,chatProfilesCache)+': '+String(row.body||'').slice(0,140);const cancel=document.createElement('button');cancel.type='button';cancel.textContent='Cancel reply';cancel.addEventListener('click',function(){selectedChatReply=null;context.hidden=true;});context.append(label,cancel);context.hidden=false;chatInput.focus();chatInput.placeholder='Write a reply to this member…';});
  if (chatForm) chatForm.addEventListener('submit', async function (event) {
    event.preventDefault();
    if (!api || !user) { if (chatStatus) chatStatus.textContent = 'Please sign in above to post to the public chat.'; return; }
    if (!profile || !profile.display_name) { if (chatStatus) chatStatus.textContent = 'Save your username above before chatting.'; $('#forum-username-panel').hidden = false; $('#forum-display-name').focus(); return; }
    const body = String(chatInput.value || '').trim();
    if (!body || body.length > 1200) { if (chatStatus) chatStatus.textContent = 'Messages must be 1–1,200 characters.'; return; }
    chatSend.disabled = true;
    try {
      const savedMessage = await api.rest('forum_chat_messages?select=id,is_hidden', { method: 'POST', body: { author_id: user.id, body: body, reply_to_message_id: selectedChatReply ? selectedChatReply.id : null }, prefer: 'return=representation' });
      const postedMessage = Array.isArray(savedMessage) ? savedMessage[0] : savedMessage;
      let autoTopicSaved = false;
      let autoTopicPending = false;
      try {
        const classification = classifyChatTopic(body);
        if (postedMessage && validUuid(postedMessage.id) && classification && body.length >= 40 && profile) {
          const category = categories.find(function (item) { return item.slug === classification.slug; });
          if (category) {
            const title = classification.title.length >= 8 ? classification.title.slice(0, 160) : ('Workshop discussion: ' + classification.title).slice(0, 160);
            const topicBody = 'Automatically saved from the public live workshop chat. Original message by ' + (profile.display_name || 'community member') + ':\\n\\n' + body;
            const savedTopic = await api.rest('forum_topics?select=id,is_hidden', {
              method: 'POST',
              body: { category_id: category.id, author_id: user.id, title: title, body: topicBody, source_chat_message_id: postedMessage.id },
              prefer: 'return=representation'
            });
            const savedTopicRow = Array.isArray(savedTopic) ? savedTopic[0] : savedTopic;
            autoTopicSaved = Boolean(savedTopicRow && validUuid(savedTopicRow.id));
            autoTopicPending = Boolean(savedTopicRow && savedTopicRow.is_hidden);
          }
        }
      } catch (_) { /* Chat must still work if auto-topic promotion is rate-limited or unavailable. */ }
      chatInput.value = ''; selectedChatReply = null; $('#forum-chat-reply-context').hidden = true; chatInput.placeholder = 'Ask a concise diagnostic question. Never share VINs, passwords or customer data.'; if (chatStatus) {
        const messageStatus = postedMessage && postedMessage.is_hidden ? 'Message submitted for approval' : 'Message posted';
        const topicStatus = autoTopicSaved ? (autoTopicPending ? 'Discussion also submitted for approval' : 'Discussion saved automatically to Workshop Topics') : '';
        chatStatus.textContent = [messageStatus, topicStatus].filter(Boolean).join('. ') + '.';
      }
      await loadChatMessages();
      if (autoTopicSaved) { await loadCategories(); await loadTopics(); }
      // A transparent, clearly labelled automated prompt is shown locally only; it never impersonates a user or writes fake chat history.
      const assistant = document.createElement('article'); assistant.className = 'forum-chat-message assistant';
      const head = document.createElement('div'); head.className = 'forum-chat-message-head';
      const label = document.createElement('strong'); label.className = 'assistant-label'; label.textContent = 'Community Assistant · automated';
      const bodyNode = document.createElement('p'); bodyNode.textContent = assistantReply(body);
      head.append(label); assistant.append(head, bodyNode); chatList.append(assistant); chatList.scrollTop = chatList.scrollHeight;
    } catch (_) { if (chatStatus) chatStatus.textContent = 'Message could not be posted. Check your sign-in or try again shortly.'; }
    finally { chatSend.disabled = !user; }
  });
  loadChatMessages();
  window.setInterval(loadChatMessages, 12000);


  // Separate private request boxes; row-level security restricts access to the requester and authorized moderators.
  const requestForms=Array.from(document.querySelectorAll('.forum-request-form[data-request-type]')),requestList=$('#forum-request-list'),requestMessage=$('#forum-request-message');
  function requestTypeLabel(v){return({suggestion:'Suggestions & general requirements',service_requirement:'Service requirement',feature_request:'Website / forum feature',software_requirement:'Software requirement',wiring_diagram:'Wiring diagram requirement',issue:'Problem / complaint',other:'Other'})[v]||'Request';}
  async function loadCustomerRequests(){
    if(!api||!user||!requestList)return;requestList.replaceChildren();const loading=document.createElement('p');loading.className='muted';loading.textContent='Loading request history…';requestList.append(loading);
    try{const rows=await api.rest('forum_customer_requests?select=id,user_id,request_type,title,body,status,admin_reply,customer_auto_reply,created_at,updated_at&customer_hidden_at=is.null&order=created_at.desc&limit=100');requestList.replaceChildren();
      if(!Array.isArray(rows)||!rows.length){const empty=document.createElement('p');empty.className='muted';empty.textContent='No requests yet. Use one of the three private request boxes above.';requestList.append(empty);return;}
      const moderator=['admin','moderator'].includes(String(user.app_metadata&&user.app_metadata.role||'').toLowerCase());
      rows.forEach(function(row){const card=document.createElement('article');card.className='forum-request-card';const head=document.createElement('div');head.className='forum-request-card-head';const type=document.createElement('span');type.className='topic-tag';type.textContent=requestTypeLabel(row.request_type);const status=document.createElement('span');status.className='state-pill';status.textContent=({open:'Received',in_review:'Under review',waiting_for_customer:'Awaiting your reply',resolved:'Resolved',closed:'Closed'}[String(row.status||'open')]||'Received');head.append(type,status);
        const title=document.createElement('h4');title.textContent=row.title||'Customer request';const body=document.createElement('p');body.textContent=row.body||'';const date=document.createElement('p');date.className='muted';date.textContent='Submitted '+formatDate(row.created_at);card.append(head,title,body,date);const steps=['Request received','Under review','Team response','Completed'];const current={open:0,in_review:1,waiting_for_customer:2,resolved:3,closed:3}[String(row.status||'open')]??0;const timeline=document.createElement('div');timeline.className='order-timeline software-order-timeline';steps.forEach(function(step,index){const item=document.createElement('span');item.className=index<=current?'active':'';item.textContent=step;timeline.append(item);if(index<steps.length-1)timeline.append(document.createTextNode(' → '));});card.append(timeline);
        if(row.customer_auto_reply){const ack=document.createElement('p');ack.className='request-admin-reply';ack.textContent=row.customer_auto_reply;card.append(ack);}if(row.admin_reply){const reply=document.createElement('p');reply.className='request-admin-reply';reply.textContent='Team reply: '+row.admin_reply;card.append(reply);}
        if(moderator){const controls=document.createElement('div');controls.className='forum-request-admin-controls';const replyInput=document.createElement('textarea');replyInput.maxLength=4000;replyInput.placeholder='Write a private reply to the customer';replyInput.value=row.admin_reply||'';const select=document.createElement('select');['open','in_review','waiting_for_customer','resolved','closed'].forEach(function(v){const o=document.createElement('option');o.value=v;o.textContent=v.replace(/_/g,' ');select.append(o);});select.value=row.status||'open';const save=document.createElement('button');save.type='button';save.className='button button-lime';save.textContent='Save admin reply';save.addEventListener('click',async function(){save.disabled=true;try{await api.rest('forum_customer_requests?id=eq.'+encodeURIComponent(row.id),{method:'PATCH',body:{admin_reply:replyInput.value.trim(),status:select.value,updated_at:new Date().toISOString()},prefer:'return=minimal'});setMessage(requestMessage,'Private admin reply saved.','success');await loadCustomerRequests();}catch(error){setMessage(requestMessage,'Could not save reply: '+(error&&error.message?String(error.message).slice(0,220):'verify moderator permissions and migration.'),'error');}finally{save.disabled=false;}});controls.append(replyInput,select,save);card.append(controls);}
        requestList.append(card);
      });
    }catch(_){requestList.replaceChildren();const error=document.createElement('p');error.className='status-message error';error.textContent='Request history is not available yet. The private-request database migration must be applied.';requestList.append(error);}
  }
  requestForms.forEach(function(form){form.addEventListener('submit',async function(event){event.preventDefault();if(!user)return setMessage(requestMessage,'Sign in to send a private request.','error');const data=new FormData(form),type=form.dataset.requestType,title=String(data.get('title')||'').trim(),body=String(data.get('body')||'').trim();if(title.length<4||body.length<10||body.length>4000)return setMessage(requestMessage,'Add a clear subject and at least 10 characters of detail.','error');const button=form.querySelector('button[type="submit"]');button.disabled=true;
    try{await api.rest('forum_customer_requests',{method:'POST',body:{user_id:user.id,request_type:type,title:title,body:body},prefer:'return=minimal'});form.reset();setMessage(requestMessage,'Request sent privately. Track its status and read the team reply in Request history below.','success');await loadCustomerRequests();}
    catch(error){setMessage(requestMessage,'Could not send the request: '+(error&&error.message?String(error.message).slice(0,220):'please check sign-in or try again shortly.'),'error');}
    finally{button.disabled=!user;}
  });});
  $('#forum-request-refresh').addEventListener('click',loadCustomerRequests);

  // Display only active, admin-published sidebar promotions from the existing site-content system.
  (function loadForumSidebarPromotion() {
    const slot = $('#forum-sidebar-ad-slot');
    const target = $('#forum-sidebar-ad-content');
    if (!slot || !target) return;
    const safeHttps = function (value) {
      try { const url = new URL(value, window.location.origin); return url.protocol === 'https:' ? url.href : null; }
      catch (_) { return null; }
    };
    fetch('/api/site-content', { headers: { Accept: 'application/json' } }).then(async function (response) {
      if (!response.ok) throw new Error('promotion unavailable');
      const data = await response.json();
      const item = (Array.isArray(data.items) ? data.items : []).find(function (entry) {
        return entry.placement === 'sidebar' && entry.kind === 'ad';
      });
      if (!item) return;
      target.replaceChildren();
      const heading = document.createElement('h3'); heading.textContent = item.title || 'Sponsored workshop resource';
      const body = document.createElement('p'); body.textContent = item.body || '';
      target.append(heading);
      const imageUrl = safeHttps(item.image_url);
      if (imageUrl) { const image = document.createElement('img'); image.src = imageUrl; image.alt = ''; image.loading = 'lazy'; image.referrerPolicy = 'no-referrer'; target.append(image); }
      target.append(body);
      const href = safeHttps(item.cta_url);
      if (href && item.cta_label) { const link = document.createElement('a'); link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer sponsored'; link.textContent = item.cta_label + ' ↗'; target.append(link); }
      slot.hidden = false;
    }).catch(function () { /* Ads are optional; a failed ad request must not affect forum use. */ });
  })();

  $('#forum-year').textContent = String(new Date().getFullYear());
  if (!api) {
    setMessage($('#forum-auth-message'), 'Account service is unavailable. The forum cannot be used until setup is complete.', 'error');
    setMessage(topicsMessage, 'Forum setup is pending.', 'error');
  } else {
    Promise.resolve().then(async function () {
      try {
        await loadCategories();
        await refreshAuthState();
        await loadTopics();
      } catch (_) {
        friendlyReadError(topicsMessage);
      }
    });
  }
})();