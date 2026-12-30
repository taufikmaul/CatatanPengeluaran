"""
tests/test_master_item_estimated_price.py — Verifikasi harga terakhir, harga perkiraan,
dan perhitungan harga per satuan resep pada API Master Item.
"""
import pytest
from httpx import AsyncClient, ASGITransport
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from app.database.connection import get_db
from app.services.dashboard_auth_service import create_session_token, SESSION_COOKIE_NAME


@pytest.fixture
async def client(db: AsyncSession):
    async def override_get_db():
        yield db

    app.dependency_overrides[get_db] = override_get_db
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac
    app.dependency_overrides.clear()


@pytest.fixture
def auth_cookies():
    return {SESSION_COOKIE_NAME: create_session_token()}


@pytest.mark.asyncio
async def test_estimated_price_fallback_and_expense_override(client: AsyncClient, auth_cookies):
    client.cookies.update(auth_cookies)

    # 1. Buat master item tanpa transaksi belanja & tanpa harga perkiraan
    create_res = await client.post(
        "/api/v1/master-items",
        json={
            "item_name": "Matcha Ceremonial Test",
            "category": "Bahan Minuman",
            "default_supplier": "Heizl Official Shop",
            "satuan_beli": "Pouch",
            "satuan_resep": "Gram",
            "konversi_resep": 250,
        },
    )
    assert create_res.status_code == 201
    created = create_res.json()
    item_id = created["id"]
    assert created["last_unit_price"] == 0.0
    assert created["estimated_price"] is None
    assert created["price_source"] == "none"
    assert created["recipe_unit_price"] is None
    assert created["last_price_date"] is None

    # 2. Set harga perkiraan melalui PUT /master-items/{id}
    update_est_res = await client.put(
        f"/api/v1/master-items/{item_id}",
        json={"estimated_price": 125000},
    )
    assert update_est_res.status_code == 200
    updated_est = update_est_res.json()
    assert updated_est["last_unit_price"] == 0.0
    assert updated_est["estimated_price"] == 125000.0
    assert updated_est["price_source"] == "estimated"
    assert updated_est["recipe_unit_price"] == 500.0  # 125000 / 250 gram
    assert updated_est["last_price_date"] is None

    # 3. Hapus harga perkiraan dengan null
    clear_res = await client.put(
        f"/api/v1/master-items/{item_id}",
        json={"estimated_price": None},
    )
    assert clear_res.status_code == 200
    cleared = clear_res.json()
    assert cleared["estimated_price"] is None
    assert cleared["price_source"] == "none"
    assert cleared["recipe_unit_price"] is None

    # 4. Set kembali harga perkiraan, lalu catat transaksi belanja aktual
    await client.put(f"/api/v1/master-items/{item_id}", json={"estimated_price": 100000})
    exp_res = await client.post(
        "/api/v1/expenses",
        json={
            "expense_date": "2026-12-20",
            "supplier": "Heizl Official Shop",
            "item_name": "Matcha Ceremonial Test",
            "qty": 2,
            "unit": "Pouch",
            "unit_price": 150000,
            "total_price": 300000,
            "pay_method": "Transfer",
            "pay_status": "Lunas",
        },
    )
    assert exp_res.status_code == 201

    # 5. Latest price belanja mengungguli harga perkiraan
    list_res = await client.get("/api/v1/master-items")
    assert list_res.status_code == 200
    item_after = next(it for it in list_res.json()["data"] if it["id"] == item_id)
    assert item_after["last_unit_price"] == 150000.0
    assert item_after["estimated_price"] == 100000.0
    assert item_after["price_source"] == "expense"
    assert item_after["recipe_unit_price"] == 600.0  # 150000 / 250 gram
    assert item_after["last_price_date"] == "2026-12-20"
