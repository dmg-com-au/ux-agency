$(document).ready(function () {

  /* ---------- Shared validation rules (same as contact page) ---------- */
  var NAME_STRIP = /[^\p{L}\p{M}' .\-]/gu;
  var NAME_OK  = /^\p{L}[\p{L}\p{M}' .\-]{1,59}$/u;
  var EMAIL_OK = /^[A-Za-z0-9._%+\-]+@[A-Za-z0-9](?:[A-Za-z0-9\-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9\-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,24}$/;

  function nameError(v) {
    if (!v) return 'Please enter your name.';
    if (/\d/.test(v)) return 'Name cannot contain numbers.';
    if (/@/.test(v)) return 'Please enter your name, not an email.';
    if (!NAME_OK.test(v)) return 'Name must be 2-60 letters only.';
    return '';
  }
  function emailError(v) {
    if (!v) return 'Please enter your email address.';
    if (/\s/.test(v)) return 'Email cannot contain spaces.';
    if (v.length > 254 || /\.\./.test(v) || /^\./.test(v) || /\.@/.test(v) || !EMAIL_OK.test(v)) return 'Please enter a valid email address.';
    return '';
  }

  /* ---------- Newsletter sign-up (footer, every page) ---------- */
  var $nlName = $('#newsletter_name'), $nlEmail = $('#newsletter_email'), $nlMsg = $('#show_newsletter'), $nlBtn = $('#newsletter_submit');
  if ($nlBtn.length) {
    $('head').append('<style>' +
      '.newsle_nminput.nl_invalid,.newsle_eminput.nl_invalid{border-color:#ff4d4d !important;box-shadow:0 0 0 2px #ff4d4d !important;outline:0 !important}' +
      '.newsle_nminput.nl_valid,.newsle_eminput.nl_valid{box-shadow:0 0 0 2px #5cb85c !important}' +
      '#nl_errors{clear:both;text-align:left;padding:10px 0 0;font-size:14px;line-height:1.5;color:#ff8f8f}' +
      '#nl_errors div:empty{display:none}' +
      '</style>');
    // one error line per field, shown under the inputs
    var $nlErr = $('<div id="nl_errors" role="alert" aria-live="polite"><div class="nl_e_name"></div><div class="nl_e_email"></div></div>').insertAfter($nlBtn);
    var $eName = $nlErr.find('.nl_e_name'), $eEmail = $nlErr.find('.nl_e_email');
    var NL_DEFAULT_TEXT = $nlMsg.text() || 'Sign up to our Newsletter';
    var nlSending = false;

    function nlValue($el, placeholder) { var v = $.trim($el.val() || ''); return v === placeholder ? '' : v; }
    function nlCheck($el, $err, placeholder, rule) {
      var v = nlValue($el, placeholder), msg = rule(v);
      $err.text(msg);
      $el.toggleClass('nl_invalid', !!msg).toggleClass('nl_valid', !msg && !!v);
      return msg;
    }
    var checkName  = function () { return nlCheck($nlName,  $eName,  'Name',  nameError); };
    var checkEmail = function () { return nlCheck($nlEmail, $eEmail, 'Email', emailError); };

    function nlShow(kind, text) {   // success / server messages in the top box
      // setTimeout 0 so this wins over the inline "turn the box green" click code some pages have
      setTimeout(function () {
        $nlMsg.text(text).css({
          'color': '#fff', 'text-align': 'center', 'text-transform': 'uppercase',
          'background': kind === 'error' ? '#d9534f' : '#86c724'
        });
      }, 0);
    }
    function nlReset() {
      $nlMsg.text(NL_DEFAULT_TEXT).css({ 'background': '', 'color': '', 'text-align': '', 'text-transform': '' });
    }

    // block wrong characters while typing / pasting; re-check live once a field has an error
    $nlName.on('input', function () {
      var v = this.value.replace(NAME_STRIP, '').replace(/^[\s.\-']+/, '').replace(/\s{2,}/g, ' ');
      if (v !== this.value) this.value = v;
      if ($nlName.hasClass('nl_invalid')) checkName();
    });
    $nlEmail.on('input', function () {
      var v = this.value.replace(/\s+/g, '');
      if (v !== this.value) this.value = v;
      if ($nlEmail.hasClass('nl_invalid')) checkEmail();
    });
    // validate when leaving a field (only if the visitor typed something)
    $nlName.on('blur',  function () { if (nlValue($nlName, 'Name'))   checkName();  });
    $nlEmail.on('blur', function () { if (nlValue($nlEmail, 'Email')) checkEmail(); });
    $nlName.attr('maxlength', 60);
    $nlEmail.attr('maxlength', 254);
    $nlName.add($nlEmail).on('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); $nlBtn.trigger('click'); }
    }).on('focus', function () { if ($nlMsg.text() !== NL_DEFAULT_TEXT && !/success/i.test($nlMsg.text())) nlReset(); });

    $nlBtn.on('click', async function (event) {
      event.preventDefault();
      if (nlSending) return;
      var nErr = checkName(), eErr = checkEmail();
      if (nErr || eErr) {
        nlReset();                                   // keep the heading normal; errors are under the fields
        setTimeout(nlReset, 0);                      // undo the legacy green box some pages add on click
        (nErr ? $nlName : $nlEmail).trigger('focus');
        return;
      }
      var name = nlValue($nlName, 'Name'), email = nlValue($nlEmail, 'Email');
      nlSending = true; $nlBtn.css('opacity', 0.6);
      $nlMsg.text('Please wait...');
      try {
        const response = await fetch('/api/newsletter', {
          method: 'POST', headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({name, email})
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || ('Server error (' + response.status + '). Please try again.'));
        nlShow('success', 'SUCCESS! Thank you.');
        $nlName.val('Name').removeClass('nl_invalid nl_valid');
        $nlEmail.val('Email').removeClass('nl_invalid nl_valid');
        $eName.text(''); $eEmail.text('');
      } catch (error) {
        nlShow('error', error.message || 'Something went wrong. Please try again.');
      } finally {
        nlSending = false; $nlBtn.css('opacity', '');
      }
    });
  }

  /* ---------- Contact form (validation lives in contact.html and runs first) ---------- */
  $('#contact_submit').on('click', async function (event) {
    event.preventDefault();
    const payload = {
      name: ($('#contact_name').val() || '').trim(),
      email: ($('#contact_email').val() || '').trim(),
      phone: ($('#contact_phone').val() || '').trim(),
      subject: ($('#contact_subject').val() || '').trim(),
      message: ($('#contact_message').val() || '').trim(),
      marketing_optin: $('#contact_optin').is(':checked') ? 'yes' : ''
    };
    const status = $('#form_status');
    status.text('Sending your message...').show();
    try {
      const response = await fetch('/api/contact', {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || ('Server error (' + response.status + '). Please try again.'));
      status.html('<span class="ok">Thanks for your message.</span>').show();
      $('#form_div')[0]?.reset();
    } catch (error) { status.html('<span class="wrong"></span>').find('.wrong').text(error.message || 'Something went wrong. Please try again.'); }
  });
});
