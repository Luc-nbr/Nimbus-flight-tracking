# Auth email templates

`confirmation.html` is the sign-up email: a 6-digit code (`{{ .Token }}`) that
the pilot types into the app (AuthScreen, `verifyOtp` type `signup`). Subject:
`{{ .Token }} is your Kronos Flight code`.

Supabase only accepts custom templates once a custom SMTP server is set
(Authentication > Emails > SMTP settings). Sender: `noreply@kronosflight.nl`,
name `Kronos Flight`. After that, paste the template under Authentication >
Emails > Templates > Confirm signup, or apply it with the Management API:

```bash
python3 - <<'PY'
import json, os, urllib.request
html = open("supabase/templates/confirmation.html").read()
body = {"mailer_subjects_confirmation": "{{ .Token }} is your Kronos Flight code", "mailer_templates_confirmation_content": html}
req = urllib.request.Request("https://api.supabase.com/v1/projects/gpjmgwuxqkygsxktwdxy/config/auth", json.dumps(body).encode(), method="PATCH",
    headers={"Authorization": "Bearer " + os.environ["SUPABASE_ACCESS_TOKEN"], "Content-Type": "application/json"})
print(urllib.request.urlopen(req).status)
PY
```

Until then Supabase sends its own email with a link; the app accepts both.
