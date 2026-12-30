"""
app/api/router.py — Main API v1 Router
"""
from fastapi import APIRouter
from app.api.auth import router as auth_router
from app.api.expenses import router as expenses_router
from app.api.reports import router as reports_router
from app.api.config import router as config_router
from app.api.import_data import router as import_router
from app.api.master_item_steward import router as master_item_steward_router
from app.api.master_items import router as master_items_router
from app.api.suppliers import router as suppliers_router
from app.api.budgets import router as budgets_router
from app.api.jobs import router as jobs_router
from app.api.purchase_requests import router as purchase_requests_router
from app.api.bank_accounts import router as bank_accounts_router
from app.api.incoming_transactions import router as incoming_transactions_router
from app.api.bank_transfers import router as bank_transfers_router
from app.api.reconciliation import router as reconciliation_router
from app.api.menus import router as menus_router, public_menus_router
from app.api.assets import router as assets_router
from app.api.ai_chat import router as ai_chat_router
from app.api.transfer_proofs import router as transfer_proofs_router
from app.api.accounting_locks import router as accounting_locks_router
from app.api.accounting_entries import router as accounting_entries_router
from app.api.loans import router as loans_router
from app.api.employee_loans import router as employee_loans_router
from app.api.prepaid_expenses import router as prepaid_expenses_router
from app.api.inventory_adjustments import router as inventory_adjustments_router
from app.api.journal_adjustments import router as journal_adjustments_router
from app.api.production import router as production_router
from app.api.storefront_opname import router as storefront_opname_router
from app.api.inventory import router as inventory_router
from app.api.staff import router as staff_router
from app.api.racks import router as racks_router

api_router = APIRouter(prefix="/api/v1")

api_router.include_router(auth_router)
api_router.include_router(expenses_router)
api_router.include_router(reports_router)
api_router.include_router(config_router)
api_router.include_router(import_router)
api_router.include_router(master_item_steward_router)
api_router.include_router(master_items_router)
api_router.include_router(suppliers_router)
api_router.include_router(budgets_router)
api_router.include_router(jobs_router)
api_router.include_router(purchase_requests_router)
api_router.include_router(bank_accounts_router)
api_router.include_router(incoming_transactions_router)
api_router.include_router(bank_transfers_router)
api_router.include_router(reconciliation_router)
api_router.include_router(menus_router)
api_router.include_router(public_menus_router)
api_router.include_router(assets_router)
api_router.include_router(ai_chat_router)
api_router.include_router(transfer_proofs_router)
api_router.include_router(accounting_locks_router)
api_router.include_router(accounting_entries_router)
api_router.include_router(loans_router)
api_router.include_router(employee_loans_router)
api_router.include_router(prepaid_expenses_router)
api_router.include_router(inventory_adjustments_router)
api_router.include_router(journal_adjustments_router)
api_router.include_router(production_router)
api_router.include_router(storefront_opname_router)
api_router.include_router(inventory_router)
api_router.include_router(staff_router)
api_router.include_router(racks_router)

