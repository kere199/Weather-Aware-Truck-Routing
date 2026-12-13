from django.urls import path

from . import views

urlpatterns = [
    path("health", views.HealthView.as_view(), name="health"),
    path("v1/places/suggest", views.PlaceSuggestView.as_view(), name="place-suggest"),
    path("v1/places/reverse", views.PlaceReverseView.as_view(), name="place-reverse"),
    path("v1/trip-plans", views.TripPlanView.as_view(), name="trip-plans"),
    path("v1/trip-plans/<uuid:plan_id>/heatmap", views.HeatmapView.as_view(), name="heatmap"),
]
