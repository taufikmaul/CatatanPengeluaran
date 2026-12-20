"""
app/scheduler/jobs.py — Background jobs dengan APScheduler
1. Auto-report mingguan (Senin pagi)
2. Google Sheets sync (setiap 5 menit)
"""
import asyncio
from datetime import datetime
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from app.config import settings
from app.database.connection import AsyncSessionLocal


scheduler = AsyncIOScheduler(timezone="Asia/Jakarta")


# ──────────────────────────────────────────────
# Job 1: Auto-Report Mingguan
# ──────────────────────────────────────────────

async def job_send_weekly_report() -> None:
    """
    Kirim laporan otomatis setiap Senin pagi ke chat yang dikonfigurasi.
    Port dari konsep schedule di GAS (tapi GAS tidak bisa melakukan ini native).
    """
    if not settings.report_chat_id:
        return

    try:
        async with AsyncSessionLocal() as db:
            from app.services.expense_service import get_monthly_report
            from app.bot.telegram_client import send_message
            from app.utils.formatters import fmt_rupiah

            now = datetime.now()
            report = await get_monthly_report(db, now.year, now.month)

            MONTHS = ["Januari","Februari","Maret","April","Mei","Juni",
                      "Juli","Agustus","September","Oktober","November","Desember"]
            bulan = MONTHS[report["month"] - 1]

            msg = (
                f"📅 *LAPORAN OTOMATIS — {bulan.upper()} {report['year']}*\n"
                f"_(Dikirim setiap Senin pagi)_\n\n"
                f"💰 *Total Lunas: {fmt_rupiah(report['total_lunas'])}*\n\n"
                f"📂 *Breakdown Kategori:*\n"
            )
            for kat, total in sorted(report["per_kategori"].items(), key=lambda x: -x[1]):
                msg += f"▪️ {kat}: {fmt_rupiah(total)}\n"

            if report["list_hutang"]:
                msg += f"\n⚠️ *{len(report['list_hutang'])} Tagihan Belum Lunas*\n"
                for h in report["list_hutang"][:5]:
                    msg += f"• {h['barang']} — {fmt_rupiah(h['nominal'])}\n"

            await send_message(
                chat_id=int(settings.report_chat_id),
                text=msg,
                thread_id=settings.report_thread_id or None,
            )
            print(f"[SCHEDULER] Weekly report sent at {now}")

    except Exception as e:
        print(f"[SCHEDULER ERROR] job_send_weekly_report: {e}")


# ──────────────────────────────────────────────
# Job 2: Google Sheets Sync
# ──────────────────────────────────────────────

async def job_sync_sheets() -> None:
    """Sync data baru ke Google Sheets setiap 5 menit."""
    if not settings.spreadsheet_id:
        return

    try:
        async with AsyncSessionLocal() as db:
            from app.services.sheets_service import sync_to_sheets
            count = await sync_to_sheets(db)
            if count > 0:
                print(f"[SCHEDULER] Synced {count} rows to Google Sheets")
    except Exception as e:
        print(f"[SCHEDULER ERROR] job_sync_sheets: {e}")


# ──────────────────────────────────────────────
# Job 3: Reminder Harian Tagihan Belum Lunas (Hutang)
# ──────────────────────────────────────────────

async def job_send_unpaid_reminder() -> None:
    """
    Kirim pengingat harian untuk tagihan berstatus Belum Lunas / Hutang,
    lengkap dengan tombol inline sekali klik untuk menandai Lunas.
    """
    if not settings.report_chat_id:
        return

    try:
        async with AsyncSessionLocal() as db:
            from sqlalchemy import select, or_
            from app.models.expense import Expense
            from app.bot.telegram_client import send_message
            from app.utils.formatters import fmt_rupiah, get_due_date_status_label

            result = await db.execute(
                select(Expense)
                .where(
                    or_(
                        Expense.pay_status.ilike("%belum%"),
                        Expense.pay_status.ilike("%hutang%"),
                        Expense.pay_status.ilike("%tempo%"),
                        Expense.pay_status.ilike("%dp%"),
                        Expense.pay_status.ilike("%sebagian%"),
                    )
                )
                .order_by(Expense.expense_date.asc(), Expense.id.asc())
            )
            unpaid_list = result.scalars().all()
            if not unpaid_list:
                return

            today = datetime.now().date()
            from app.services.expense_service import get_expense_payment_breakdown
            total_hutang = sum(get_expense_payment_breakdown(e)[2] for e in unpaid_list)

            # Prioritaskan tagihan yang sudah lewat tempo (overdue) atau hari ini / segera
            def _unpaid_sort_priority(exp):
                st = get_due_date_status_label(exp.due_date, ref_date=today)
                urgency_rank = {"overdue": 0, "today": 1, "soon": 2, "upcoming": 3, "none": 4}
                return (
                    urgency_rank.get(st["urgency"], 4),
                    st["days_left"] if st["days_left"] is not None else 9999,
                    exp.expense_date,
                )

            sorted_unpaid = sorted(unpaid_list, key=_unpaid_sort_priority)

            msg = (
                f"⏰ *PENGINGAT TAGIHAN BELUM LUNAS*\n"
                f"Total: *{len(unpaid_list)} tagihan ({fmt_rupiah(total_hutang)})*\n\n"
            )

            inline_rows = []
            for idx, e in enumerate(sorted_unpaid[:8], start=1):
                tot_val, paid_val, rem_val, pct_val = get_expense_payment_breakdown(e)
                nominal = fmt_rupiah(rem_val)
                dp_note = f" _(DP {pct_val:.0f}% dari {fmt_rupiah(tot_val)})_" if paid_val > 0 else ""
                sup = f" ({e.supplier})" if e.supplier and e.supplier != "-" else ""
                tempo_info = ""
                if e.due_date and str(e.due_date).strip() != "-":
                    st = get_due_date_status_label(e.due_date, ref_date=today)
                    if st["urgency"] in ("overdue", "today", "soon"):
                        tempo_info = f"\n   ↳ {st['label']}"
                    elif st["parsed_date"]:
                        tempo_info = f" _(Tempo: {st['iso_string']})_"
                    else:
                        tempo_info = f" _(Tempo: {e.due_date})_"

                msg += f"{idx}. *#{e.id} {e.item_name}*{sup} — Sisa {nominal}{dp_note}{tempo_info}\n"
                inline_rows.append([
                    {
                        "text": f"✅ Tandai Lunas #{e.id} ({e.item_name[:18]})",
                        "callback_data": f"mark_paid:{e.id}",
                    }
                ])

            if len(unpaid_list) > 8:
                msg += f"\n_...dan {len(unpaid_list) - 8} tagihan lainnya._\n"

            inline_rows.append([
                {"text": "🌐 Buka Dashboard", "url": settings.public_dashboard_url}
            ])

            await send_message(
                chat_id=int(settings.report_chat_id),
                text=msg,
                thread_id=settings.report_thread_id or None,
                reply_markup={"inline_keyboard": inline_rows},
            )
            print(f"[SCHEDULER] Unpaid reminder sent ({len(unpaid_list)} items)")

    except Exception as e:
        print(f"[SCHEDULER ERROR] job_send_unpaid_reminder: {e}")


# ──────────────────────────────────────────────
# Job 4: Pengingat Mingguan Reimburse per User (Senin jam 09:30 WIB)
# ──────────────────────────────────────────────

async def job_send_weekly_reimburse_reminder() -> None:
    """Kirim pengingat mingguan talangan belum diganti ke masing-masing user via DM dan ringkasan ke admin."""
    try:
        async with AsyncSessionLocal() as db:
            from app.services.expense_service import (
                get_outstanding_reimbursements,
                group_reimbursements_by_user,
            )
            from app.bot.reimburse import build_user_review, build_admin_review
            from app.bot.telegram_client import send_message

            items = await get_outstanding_reimbursements(db)
            if not items:
                return

            groups = await group_reimbursements_by_user(db, items)

            # 1. Kirim review talangan ke masing-masing user via DM pribadi
            for g in groups:
                if g.get("telegram_id"):
                    msg_text, reply_markup = build_user_review(g, is_reminder=True)
                    await send_message(
                        chat_id=int(g["telegram_id"]),
                        text=msg_text,
                        reply_markup=reply_markup,
                    )

            # 2. Kirim ringkasan admin jika ada admin chat ID / report chat ID
            admin_targets: set[int] = set()
            if settings.dashboard_pin_chat_id and settings.dashboard_pin_chat_id.strip().lstrip("-").isdigit():
                admin_targets.add(int(settings.dashboard_pin_chat_id.strip()))
            if settings.admin_telegram_ids:
                for a in settings.admin_telegram_ids.split(","):
                    if a.strip().lstrip("-").isdigit():
                        admin_targets.add(int(a.strip()))

            admin_text, admin_keyboard = build_admin_review(groups)
            for target_id in admin_targets:
                await send_message(
                    chat_id=target_id,
                    text=f"⏰ *PENGINGAT MINGGUAN TALANGAN USER*\n\n" + admin_text,
                    reply_markup=admin_keyboard,
                )

            print(f"[SCHEDULER] Weekly reimburse reminder sent ({len(items)} items, {len(groups)} users)")

    except Exception as e:
        print(f"[SCHEDULER ERROR] job_send_weekly_reimburse_reminder: {e}")


# ──────────────────────────────────────────────
# Job 5: Auto-Sync Background Master Item & Supplier (5x Sehari: 06, 10, 14, 18, 22 WIB)
# ──────────────────────────────────────────────

async def job_auto_sync_delta() -> None:
    """
    Auto-sync inkremental (delta) 5x sehari untuk data transaksi yang baru dibuat atau diubah:
    Menghubungkan transaksi yang belum sinkron ke Master Item dan Master Supplier secara ringan.
    """
    try:
        async with AsyncSessionLocal() as db:
            from app.services.expense_service import sync_changed_expenses_delta
            res = await sync_changed_expenses_delta(db, limit=250, actor="scheduler:auto_sync")
            if res.get("synced_count", 0) > 0:
                print(f"[SCHEDULER] Auto-sync delta: {res.get('message')}")
    except Exception as e:
        print(f"[SCHEDULER ERROR] job_auto_sync_delta: {e}")


# ──────────────────────────────────────────────
# Job 6: Pengingat Harian Catatan Produksi Dapur
# ──────────────────────────────────────────────

async def job_send_daily_production_reminder() -> None:
    """
    Kirim pengingat harian ke topik produksi jika sampai jam cutoff belum ada catatan produksi hari ini.
    """
    if not getattr(settings, "produksi_reminder_enabled", False):
        return

    chat_id, thread_id = settings.get_produksi_target_chat_and_thread()
    if not chat_id:
        return

    try:
        from datetime import datetime
        from zoneinfo import ZoneInfo
        from sqlalchemy import func, select
        from app.bot import telegram_client as tg
        from app.models.production import ProductionEntry

        today_jkt = datetime.now(ZoneInfo("Asia/Jakarta")).date()
        async with AsyncSessionLocal() as db:
            cnt_res = await db.execute(
                select(func.count(ProductionEntry.id)).where(
                    ProductionEntry.production_date == today_jkt
                )
            )
            existing_count = int(cnt_res.scalar() or 0)

        if existing_count > 0:
            return

        msg = (
            "Pengingat Catatan Produksi Harian\n\n"
            f"Belum ada catatan produksi untuk tanggal {today_jkt.isoformat()}.\n"
            "Kirim teks laporan, voice note, atau foto papan tulis produksi di topik ini, "
            "atau gunakan tombol di bawah."
        )
        keyboard = {
            "inline_keyboard": [
                [
                    {"text": "Salin Pola Kemarin", "callback_data": "prod_yest"},
                    {"text": "Input via Web", "url": f"{settings.public_dashboard_url}/produksi"},
                ]
            ]
        }
        await tg.send_message(chat_id, msg, thread_id, reply_markup=keyboard, parse_mode=None)
    except Exception as e:
        print(f"[SCHEDULER ERROR] job_send_daily_production_reminder: {e}")


def refresh_production_reminder_job() -> None:
    """Perbarui jadwal reminder produksi saat pengaturan jam cutoff berubah di runtime."""
    hour = max(0, min(23, int(getattr(settings, "produksi_reminder_hour", 19) or 19)))
    scheduler.add_job(
        job_send_daily_production_reminder,
        trigger=CronTrigger(
            hour=hour,
            minute=0,
            timezone="Asia/Jakarta",
        ),
        id="daily_production_reminder",
        replace_existing=True,
    )


# ──────────────────────────────────────────────
# Job 7: Pengingat Harian Opname Etalase
# ──────────────────────────────────────────────

async def job_send_daily_opname_reminder() -> None:
    """Kirim pengingat ke Telegram jika sampai jam cutoff belum ada sesi opname etalase tersubmit."""
    if not getattr(settings, "opname_reminder_enabled", False):
        return

    chat_id, thread_id = settings.get_opname_target_chat_and_thread()
    if not chat_id:
        return

    try:
        from datetime import datetime
        from zoneinfo import ZoneInfo
        from sqlalchemy import func, select
        from app.bot import telegram_client as tg
        from app.models.storefront_opname import StorefrontOpnameSession

        today_jkt = datetime.now(ZoneInfo("Asia/Jakarta")).date()
        async with AsyncSessionLocal() as db:
            cnt_res = await db.execute(
                select(func.count(StorefrontOpnameSession.id)).where(
                    StorefrontOpnameSession.opname_date == today_jkt,
                    StorefrontOpnameSession.status.in_(("submitted", "locked")),
                )
            )
            submitted_count = int(cnt_res.scalar() or 0)

        if submitted_count > 0:
            return

        msg = (
            "Pengingat Opname Etalase Harian\n\n"
            f"Belum ada submit opname closing untuk tanggal {today_jkt.isoformat()}.\n"
            "Silakan lengkapi hitungan fisik melalui halaman Opname Etalase."
        )
        base_url = (getattr(settings, "public_dashboard_url", "") or "").rstrip("/")
        keyboard = (
            {
                "inline_keyboard": [
                    [{"text": "Isi Opname Etalase", "url": f"{base_url}/opname-etalase"}]
                ]
            }
            if base_url
            else None
        )
        await tg.send_message(chat_id, msg, thread_id, reply_markup=keyboard, parse_mode=None)
    except Exception as e:
        print(f"[SCHEDULER ERROR] job_send_daily_opname_reminder: {e}")


# Job 8: Pengingat harian stok bahan minimum dan lot kedaluwarsa

async def job_send_daily_inventory_alerts() -> None:
    """Kirim peringatan harian stok di bawah minimum & lot mendekati kedaluwarsa (maksimal 1x per hari)."""
    try:
        from datetime import datetime
        from zoneinfo import ZoneInfo
        from app.services.inventory_service import send_daily_inventory_telegram_alert

        today_jkt = datetime.now(ZoneInfo("Asia/Jakarta")).date()
        async with AsyncSessionLocal() as db:
            await send_daily_inventory_telegram_alert(db, today_date=today_jkt)
            await db.commit()
    except Exception as e:
        print(f"[SCHEDULER ERROR] job_send_daily_inventory_alerts: {e}")


def refresh_opname_reminder_job() -> None:
    """Perbarui jadwal reminder opname etalase saat pengaturan jam cutoff berubah di runtime."""
    hour = max(0, min(23, int(getattr(settings, "opname_reminder_hour", 21) or 21)))
    scheduler.add_job(
        job_send_daily_opname_reminder,
        trigger=CronTrigger(
            hour=hour,
            minute=0,
            timezone="Asia/Jakarta",
        ),
        id="daily_opname_reminder",
        replace_existing=True,
    )


# ──────────────────────────────────────────────
# Setup & Start Scheduler
# ──────────────────────────────────────────────

# ──────────────────────────────────────────────
# Job 8: Master Item Data Steward (Audit Duplikat AI Harian — 02:30 WIB)
# ──────────────────────────────────────────────

async def job_run_master_item_steward() -> None:
    """
    Audit duplikat & normalisasi satuan Master Item 1x sehari (02:30 WIB, hemat token).
    Delta sync transaksi tetap berjalan terpisah 5x sehari melalui job_auto_sync_delta.
    """
    try:
        async with AsyncSessionLocal() as db:
            from app.agent.steward.orchestrator import run_steward_cycle
            from app.services.system_setting_service import get_all_system_settings

            all_settings = await get_all_system_settings(db)
            auto_merge_flag = all_settings.get("steward_auto_merge_enabled", "")
            mode = "auto_safe" if str(auto_merge_flag).lower() in ("true", "1", "yes") else "suggest_only"
            run = await run_steward_cycle(
                db,
                trigger_source="scheduler",
                mode=mode,
                min_score=0.65,
                max_pairs=50,
                run_backfill=True,
                notify_owner=True,
            )
            await db.commit()
            print(
                f"[SCHEDULER] Master Item Steward ({mode}): "
                f"status={run.status}, proposals={run.proposals_created}, "
                f"blocked={run.blocked_count}, auto_applied={run.auto_applied_count}"
            )
    except Exception as e:
        print(f"[SCHEDULER ERROR] job_run_master_item_steward: {e}")


def setup_scheduler() -> AsyncIOScheduler:
    """Daftarkan semua jobs ke scheduler."""

    # Parse jam auto-report dari config (format "HH:MM")
    try:
        report_hour, report_minute = settings.auto_report_time.split(":")
    except ValueError:
        report_hour, report_minute = "8", "0"

    # Job 1: Laporan otomatis — setiap Senin jam AUTO_REPORT_TIME WIB
    scheduler.add_job(
        job_send_weekly_report,
        trigger=CronTrigger(
            day_of_week="mon",
            hour=int(report_hour),
            minute=int(report_minute),
            timezone="Asia/Jakarta",
        ),
        id="weekly_report",
        replace_existing=True,
    )

    # Job 2: Pengingat harian tagihan belum lunas — setiap hari jam 09:00 WIB
    scheduler.add_job(
        job_send_unpaid_reminder,
        trigger=CronTrigger(
            hour=9,
            minute=0,
            timezone="Asia/Jakarta",
        ),
        id="unpaid_reminder",
        replace_existing=True,
    )

    # Job 4: Pengingat mingguan reimburse ke user & admin — setiap Senin jam 09:30 WIB
    scheduler.add_job(
        job_send_weekly_reimburse_reminder,
        trigger=CronTrigger(
            day_of_week="mon",
            hour=9,
            minute=30,
            timezone="Asia/Jakarta",
        ),
        id="reimburse_reminder",
        replace_existing=True,
    )

    # Job 5: Auto-sync background Master Item & Supplier — 5x sehari (06:00, 10:00, 14:00, 18:00, 22:00 WIB)
    scheduler.add_job(
        job_auto_sync_delta,
        trigger=CronTrigger(
            hour="6,10,14,18,22",
            minute=0,
            timezone="Asia/Jakarta",
        ),
        id="background_delta_sync",
        replace_existing=True,
    )

    refresh_production_reminder_job()
    refresh_opname_reminder_job()

    scheduler.add_job(
        job_send_daily_inventory_alerts,
        trigger=CronTrigger(
            hour=8,
            minute=15,
            timezone="Asia/Jakarta",
        ),
        id="daily_inventory_alerts",
        replace_existing=True,
    )

    # Job 8: Master Item Data Steward — audit duplikat AI 1x sehari jam 02:30 WIB (hemat token)
    scheduler.add_job(
        job_run_master_item_steward,
        trigger=CronTrigger(
            hour=2,
            minute=30,
            timezone="Asia/Jakarta",
        ),
        id="master_item_steward_daily",
        replace_existing=True,
    )

    return scheduler
