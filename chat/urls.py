from django.urls import path

from . import views

app_name = "chat"

urlpatterns = [
    path("", views.chat_home, name="home"),
    path("join/<str:invite_code>/", views.join_by_code, name="join"),
    path("api/groups/", views.api_groups, name="api_groups"),
    path("api/groups/create/", views.api_group_create, name="api_group_create"),
    path("api/groups/<int:group_id>/delete/", views.api_group_delete, name="api_group_delete"),
    path("api/groups/<int:group_id>/leave/", views.api_group_leave, name="api_group_leave"),
    path("api/groups/<int:group_id>/members/", views.api_group_members, name="api_group_members"),
    path("api/groups/<int:group_id>/invite/", views.api_group_invite, name="api_group_invite"),
    path("api/groups/<int:group_id>/messages/", views.api_messages, name="api_messages"),
    path("api/groups/<int:group_id>/send/", views.api_send, name="api_send"),
    path("api/ping/", views.api_ping, name="api_ping"),
    path("api/unread/", views.api_unread, name="api_unread"),
    path("api/messages/<int:msg_id>/recall/", views.api_recall, name="api_recall"),
    path("api/invitations/<int:inv_id>/<str:action>/", views.api_invitation_reply, name="api_invitation_reply"),
    path("api/drama/<str:cid>/", views.api_drama_card, name="api_drama_card"),
    path("api/share/search/", views.api_share_search, name="api_share_search"),
    path("api/users/search/", views.api_user_search, name="api_user_search"),
    path("api/settings/", views.api_settings, name="api_settings"),
]
