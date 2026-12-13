"""Channel message composer (WhatsApp, SMS, Email) using strictly Confirmed items + post-check."""

from __future__ import annotations

from app.schemas import BriefItem, ClientMessages, QuestionItem


def _verify_recap_lines(recap_lines: list[str], confirmed_items: list[BriefItem]) -> list[str]:
    """Post-check: ensure every recap line maps directly to a Confirmed item."""
    allowed_texts = {item.text.strip() for item in confirmed_items if item.label == "Confirmed"}
    verified: list[str] = []
    for line in recap_lines:
        clean_line = line.lstrip("-*• ").strip()
        if any(clean_line == allowed or allowed in clean_line for allowed in allowed_texts):
            verified.append(line)
    return verified


def compose_client_messages(
    items: list[BriefItem],
    questions: list[QuestionItem],
    project_type: str = "website",
) -> ClientMessages:
    """Build WhatsApp, SMS, and Email messages using ONLY Confirmed items in the recap."""
    confirmed_items = [item for item in items if item.label == "Confirmed"]
    open_questions = [q for q in questions if q.status == "open"]

    raw_recap = [f"- {item.text}" for item in confirmed_items]
    recap_lines = _verify_recap_lines(raw_recap, confirmed_items)

    # WhatsApp
    wa_parts = [f"Hi! Thanks for sharing your {project_type} details."]
    if recap_lines:
        wa_parts.append("\n*Confirmed so far:*\n" + "\n".join(recap_lines))
    else:
        wa_parts.append("\n*Confirmed so far:*\n- Nothing locked in yet — a few quick details needed.")

    if open_questions:
        q_lines = [f"{idx}. {q.text}" for idx, q in enumerate(open_questions, start=1)]
        wa_parts.append("\n*Quick questions to finalize:*\n" + "\n".join(q_lines))
    else:
        wa_parts.append("\nEverything looks clear on our end — ready to get started!")
    whatsapp = "\n".join(wa_parts)

    # SMS (concise)
    confirmed_count = len(recap_lines)
    if open_questions:
        top_qs = " | ".join(q.text for q in open_questions[:2])
        extra = f" (+{len(open_questions) - 2} more)" if len(open_questions) > 2 else ""
        sms = (
            f"Thanks for the {project_type} brief ({confirmed_count} confirmed). "
            f"Quick check: {top_qs}{extra}"
        )
    else:
        sms = f"Thanks for the {project_type} brief! All {confirmed_count} details confirmed — ready to proceed."
    if len(sms) > 320:
        sms = sms[:317].rstrip() + "..."

    # Email
    email_lines = [
        f"Subject: Quick confirmation on your {project_type} brief",
        "",
        "Hi there,",
        "",
        f"Thanks for sending over your {project_type} requirements. Here is what we have confirmed so far:",
        "",
    ]
    if recap_lines:
        email_lines.extend(recap_lines)
    else:
        email_lines.append("- No specific requirements confirmed yet.")

    if open_questions:
        email_lines.extend(["", "To lock in the scope, could you please clarify:"])
        for idx, q in enumerate(open_questions, start=1):
            email_lines.append(f"{idx}. {q.text}")
    else:
        email_lines.extend(["", "Everything is confirmed and we are ready to move forward."])

    email_lines.extend(["", "Best regards,", "Project Team"])
    email = "\n".join(email_lines)

    return ClientMessages(whatsapp=whatsapp, sms=sms, email=email)
