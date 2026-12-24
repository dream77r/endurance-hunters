from io import BytesIO
from uuid import uuid4

from PIL import Image
from sqlalchemy import text
from test_social_challenges_achievements import add_activity, make_club


def test_card_photo_and_conversation_follow_membership_and_source(client, signup, database):
    owner, author = signup("photo-creator")
    _, member = signup("photo-member")
    _, outsider = signup("photo-outsider")
    club = make_club(client, author, name="Photo club")
    client.post(f"/api/v1/clubs/{club['id']}/join", headers=member)
    ride = add_activity(database, owner)
    card = client.post(
        f"/api/v1/social/activities/{ride}/publish", headers=author, json={"club_id": club["id"]}
    ).json()["id"]
    path = f"/api/v1/social/cards/{card}"
    image = Image.new("RGB", (32, 16), "red")
    metadata = Image.Exif()
    metadata[270] = "Home GPS 51, 32"
    out = BytesIO()
    image.save(out, format="JPEG", exif=metadata)

    def upload(headers, data):
        return client.put(
            path + "/photo", files={"file": ("home.jpg", data, "image/jpeg")}, headers=headers
        )

    assert upload(member, out.getvalue()).status_code == 403
    assert upload(author, b"fake").status_code == 422
    assert upload(author, out.getvalue()).status_code == 204
    photo = client.get(path + "/photo", headers=member)
    assert photo.headers["content-type"] == "image/jpeg"
    assert not Image.open(BytesIO(photo.content)).getexif() and b"Home GPS" not in photo.content
    assert client.get(path + "/photo", headers=outsider).status_code == 404
    assert client.put(path + "/reaction", headers=outsider).status_code == 404
    for _ in range(2):
        assert client.put(path + "/reaction", headers=member).status_code == 204
    body = {"id": str(uuid4()), "text": "Good ride!"}
    for _ in range(2):
        assert client.post(path + "/comments", headers=member, json=body).is_success
    detail = client.get(path + "/discussion", headers=member).json()
    assert detail["has_photo"] and detail["reactions"] == 1 and detail["reacted"]
    assert [c["text"] for c in detail["comments"]] == ["Good ride!"]
    assert not client.get(path + "/discussion", headers=author).json()["reacted"]
    assert client.delete(path + "/reaction", headers=member).status_code == 204
    with database.begin() as db:
        db.execute(
            text("UPDATE activities SET auto_share_blocked = true WHERE id=:id"), {"id": ride}
        )
    for route in ("/discussion", "/photo"):
        assert client.get(path + route, headers=member).status_code == 404
