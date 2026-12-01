# Open this file in the Extension Development Host to see naming diagnostics.
GameManager := class(creative_device):
    var player_count:int = 0
    @editable my_button : button_device = button_device{}

    OnBegin<override>()<suspends>:void =
        my_button.InteractedWithEvent.Subscribe(HandlePress)

    HandlePress(agent_ref:agent):void =
        set player_count += 1
        Print("Players: {player_count}")

    LoadDataAsync()<suspends>:void =
        Sleep(1.0)

weapon_type := enum{WEAPON_Sword, WEAPON_Bow}
