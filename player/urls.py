from django.urls import path

from . import views

app_name = "player"

urlpatterns = [
    path("", views.home, name="home"),
    path("guide/", views.guide, name="guide"),
    path("ai/city/", views.city3d, name="city3d"),
    path("ai/backstreet/", views.backstreet, name="backstreet"),
    path("ai/harune3d/", views.harune3d, name="harune3d"),
    path("ai/harune3d/f/<path:name>", views.harune3d_file, name="harune3d_file"),
    path("ai/boy3d/", views.boy3d, name="boy3d"),
    path("ai/boy3d/f/boy.vrm", views.boy3d_file, name="boy3d_file"),
    path("ai/seiya3d/", views.seiya3d, name="seiya3d"),
    path("ai/seiya3d/f/seiya.vrm", views.seiya3d_file, name="seiya3d_file"),
    path("ai/tactics/", views.tactics, name="tactics"),
    path("tools/video/", views.video_tool, name="video_tool"),
    path("ai/calendar2027/", views.calendar2027, name="calendar2027"),
    path("ai/calendar2027/img/<str:name>", views.calendar2027_img, name="calendar2027_img"),
    path("guide/media/<str:name>", views.guide_media, name="guide_media"),
    path("api/events/", views.events_api, name="events_api"),
    path("api/movies/", views.movies_api, name="movies_api"),
    path("api/song-requests/", views.song_requests, name="song_requests"),
    path("api/song-requests/missing/", views.song_request_missing, name="song_request_missing"),
    path("api/song-requests/missing/skip/", views.song_request_skip, name="song_request_skip"),
    path("api/song-requests/<int:pk>/delete/", views.song_request_delete, name="song_request_delete"),
    path("api/prefs/", views.prefs, name="prefs"),
    path("api/places/", views.places, name="places"),
    path("api/places/<int:pk>/delete/", views.place_delete, name="place_delete"),
    path("api/intro-seen/", views.intro_seen, name="intro_seen"),
    path("api/playlists/", views.playlists, name="playlists"),
    path("api/playlists/<int:pk>/", views.playlist_update, name="playlist_update"),
    path("api/playlists/<int:pk>/delete/", views.playlist_delete, name="playlist_delete"),
]
