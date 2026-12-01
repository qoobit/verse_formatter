using { /Fortnite.com/Devices }
using { /UnrealEngine.com/Temporary/Diagnostics }
using { /Verse.org/Simulation }

<# Block comment
   spanning lines #>
my_base_type := class:
    Name:string = "base"
    Values:[]int = array{1, 2, 3}

game_manager<public> := class<concrete>(creative_device):
    @editable
    Button:button_device = button_device{}

    @editable_number(float) {MinValue := option{0.0}}
    Speed:float = 1.0

    var Score:int = 0
    var MaybePlayer:?agent = false

    OnBegin<override>()<suspends>:void =
        Button.InteractedWithEvent.Subscribe(OnPressed)
        spawn { RunLoop() }
        if (Player := FindPlayer[], Score > 10):
            Print("Score: {Score}")   # trailing comment
        else if (Score <= -1):
            set Score = -1 * 2
        else:
            Print("none")

    OnPressed(Agent:agent):void =
        set Score += 1
        MyNumber := 4 + (2 * (Score + 1))
        for (Index := 0..MyNumber - 1):
            Print("{Index}")


    RunLoop()<suspends>:void =
        loop:
            Sleep(1.0)
            if (not IsReady[]) then break


    IsReady()<decides><transacts>:void =
        Score > 0

(Vector:vector3).Normalized<public>()<transacts>:vector3 =
    Vector
